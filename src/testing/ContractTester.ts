import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { AxiosResponse } from 'axios';

export interface ContractTest {
  name: string;
  description: string;
  endpoint: string;
  method: string;
  request: ContractRequest;
  expectedResponse: ContractResponse;
  assertions: ContractAssertion[];
}

export interface ContractRequest {
  headers?: Record<string, string>;
  queryParams?: Record<string, any>;
  body?: any;
  contentType?: string;
}

export interface ContractResponse {
  statusCode: number;
  headers?: Record<string, string>;
  body?: any;
  contentType?: string;
}

export interface ContractAssertion {
  type: 'status' | 'header' | 'body' | 'schema' | 'response_time' | 'custom';
  path?: string; // JSON path for body assertions
  expected: any;
  operator?: 'equals' | 'contains' | 'matches' | 'greater_than' | 'less_than' | 'exists' | 'not_exists';
  description: string;
}

export interface ContractTestResult {
  testName: string;
  passed: boolean;
  duration: number;
  error?: string;
  actualResponse?: any;
  failedAssertions?: FailedAssertion[];
}

export interface FailedAssertion {
  assertion: ContractAssertion;
  actual: any;
  expected: any;
  message: string;
}

export interface ContractSuite {
  name: string;
  version: string;
  description: string;
  tests: ContractTest[];
  setup?: ContractSetup;
  teardown?: ContractTeardown;
}

export interface ContractSetup {
  beforeAll?: string[];
  beforeEach?: string[];
  environment?: Record<string, any>;
  mockData?: any[];
}

export interface ContractTeardown {
  afterAll?: string[];
  afterEach?: string[];
  cleanup?: string[];
}

export interface ContractTestOptions {
  baseUrl: string;
  timeout?: number;
  retries?: number;
  retryDelay?: number;
  validateSchema?: boolean;
  generateReport?: boolean;
  reportFormat?: 'json' | 'html' | 'junit';
}

@Injectable()
export class ContractTester {
  private readonly logger = new Logger(ContractTester.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  async runContractTest(
    test: ContractTest,
    options: ContractTestOptions,
  ): Promise<ContractTestResult> {
    const startTime = Date.now();
    
    try {
      this.logger.log(`Running contract test: ${test.name}`);
      
      // Execute the request
      const actualResponse = await this.executeRequest(test, options);
      
      // Run assertions
      const failedAssertions = await this.runAssertions(test.assertions, actualResponse);
      
      const passed = failedAssertions.length === 0;
      const duration = Date.now() - startTime;
      
      const result: ContractTestResult = {
        testName: test.name,
        passed,
        duration,
        actualResponse,
        failedAssertions: passed ? undefined : failedAssertions,
      };
      
      if (passed) {
        this.logger.log(`Contract test passed: ${test.name} (${duration}ms)`);
      } else {
        this.logger.error(`Contract test failed: ${test.name} (${duration}ms)`);
      }
      
      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      this.logger.error(`Contract test error: ${test.name}`, error);
      
      return {
        testName: test.name,
        passed: false,
        duration,
        error: error.message,
      };
    }
  }

  async runContractSuite(
    suite: ContractSuite,
    options: ContractTestOptions,
  ): Promise<ContractTestResult[]> {
    this.logger.log(`Running contract suite: ${suite.name}`);
    
    const results: ContractTestResult[] = [];
    
    // Run setup if provided
    if (suite.setup) {
      await this.runSetup(suite.setup);
    }
    
    // Run all tests
    for (const test of suite.tests) {
      const result = await this.runContractTest(test, options);
      results.push(result);
    }
    
    // Run teardown if provided
    if (suite.teardown) {
      await this.runTeardown(suite.teardown);
    }
    
    // Generate report if requested
    if (options.generateReport) {
      await this.generateReport(suite, results, options);
    }
    
    const passedCount = results.filter(r => r.passed).length;
    this.logger.log(`Contract suite completed: ${passedCount}/${results.length} tests passed`);
    
    return results;
  }

  private async executeRequest(
    test: ContractTest,
    options: ContractTestOptions,
  ): Promise<any> {
    const url = `${options.baseUrl}${test.endpoint}`;
    const config: any = {
      method: test.method,
      url,
      timeout: options.timeout || 10000,
      headers: {
        'Content-Type': test.request.contentType || 'application/json',
        ...test.request.headers,
      },
    };

    if (test.request.queryParams) {
      config.params = test.request.queryParams;
    }

    if (test.request.body && ['POST', 'PUT', 'PATCH'].includes(test.method)) {
      config.data = test.request.body;
    }

    let retries = options.retries || 0;
    let lastError: Error;

    while (retries >= 0) {
      try {
        const response = await firstValueFrom(this.httpService.request(config));
        return {
          status: response.status,
          headers: response.headers,
          data: response.data,
        };
      } catch (error) {
        lastError = error;
        retries--;
        
        if (retries >= 0) {
          const delay = options.retryDelay || 1000;
          await this.sleep(delay);
        }
      }
    }

    throw lastError;
  }

  private async runAssertions(
    assertions: ContractAssertion[],
    actualResponse: any,
  ): Promise<FailedAssertion[]> {
    const failedAssertions: FailedAssertion[] = [];

    for (const assertion of assertions) {
      try {
        const passed = await this.evaluateAssertion(assertion, actualResponse);
        
        if (!passed) {
          failedAssertions.push({
            assertion,
            actual: this.getActualValue(assertion, actualResponse),
            expected: assertion.expected,
            message: `Assertion failed: ${assertion.description}`,
          });
        }
      } catch (error) {
        failedAssertions.push({
          assertion,
          actual: error.message,
          expected: assertion.expected,
          message: `Assertion error: ${error.message}`,
        });
      }
    }

    return failedAssertions;
  }

  private async evaluateAssertion(
    assertion: ContractAssertion,
    actualResponse: any,
  ): Promise<boolean> {
    const actual = this.getActualValue(assertion, actualResponse);
    const expected = assertion.expected;
    const operator = assertion.operator || 'equals';

    switch (assertion.type) {
      case 'status':
        return this.compareValues(actual, expected, operator);

      case 'header':
        const headerValue = actualResponse.headers?.[assertion.path];
        return this.compareValues(headerValue, expected, operator);

      case 'body':
        return this.compareValues(actual, expected, operator);

      case 'schema':
        return this.validateSchema(actual, expected);

      case 'response_time':
        return this.compareValues(actual, expected, operator);

      case 'custom':
        return this.evaluateCustomAssertion(assertion, actualResponse);

      default:
        throw new Error(`Unknown assertion type: ${assertion.type}`);
    }
  }

  private getActualValue(assertion: ContractAssertion, actualResponse: any): any {
    switch (assertion.type) {
      case 'status':
        return actualResponse.status;

      case 'header':
        return actualResponse.headers?.[assertion.path];

      case 'body':
        if (assertion.path) {
          return this.getNestedValue(actualResponse.data, assertion.path);
        }
        return actualResponse.data;

      case 'response_time':
        return actualResponse.responseTime;

      default:
        return actualResponse;
    }
  }

  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((current, key) => {
      return current && current[key] !== undefined ? current[key] : undefined;
    }, obj);
  }

  private compareValues(actual: any, expected: any, operator: string): boolean {
    switch (operator) {
      case 'equals':
        return actual === expected;

      case 'contains':
        if (typeof actual === 'string') {
          return actual.includes(expected);
        }
        if (Array.isArray(actual)) {
          return actual.includes(expected);
        }
        return JSON.stringify(actual).includes(JSON.stringify(expected));

      case 'matches':
        const regex = new RegExp(expected);
        return regex.test(String(actual));

      case 'greater_than':
        return Number(actual) > Number(expected);

      case 'less_than':
        return Number(actual) < Number(expected);

      case 'exists':
        return actual !== undefined && actual !== null;

      case 'not_exists':
        return actual === undefined || actual === null;

      default:
        return actual === expected;
    }
  }

  private validateSchema(actual: any, expected: any): boolean {
    // Basic JSON schema validation
    // In a real implementation, you would use a library like ajv
    try {
      return this.validateObjectSchema(actual, expected);
    } catch (error) {
      return false;
    }
  }

  private validateObjectSchema(obj: any, schema: any): boolean {
    if (schema.type) {
      if (schema.type === 'object' && typeof obj !== 'object') {
        return false;
      }
      if (schema.type === 'array' && !Array.isArray(obj)) {
        return false;
      }
      if (schema.type === 'string' && typeof obj !== 'string') {
        return false;
      }
      if (schema.type === 'number' && typeof obj !== 'number') {
        return false;
      }
      if (schema.type === 'boolean' && typeof obj !== 'boolean') {
        return false;
      }
    }

    if (schema.required && Array.isArray(schema.required)) {
      for (const requiredField of schema.required) {
        if (!(requiredField in obj)) {
          return false;
        }
      }
    }

    if (schema.properties && typeof obj === 'object') {
      for (const [key, valueSchema] of Object.entries(schema.properties)) {
        if (key in obj) {
          if (!this.validateObjectSchema(obj[key], valueSchema)) {
            return false;
          }
        }
      }
    }

    return true;
  }

  private evaluateCustomAssertion(assertion: ContractAssertion, actualResponse: any): boolean {
    // Custom assertion evaluation would be implemented here
    // This could involve running custom JavaScript code or calling external validation functions
    return true;
  }

  private async runSetup(setup: ContractSetup): Promise<void> {
    this.logger.log('Running contract test setup...');
    
    // Run beforeAll setup
    if (setup.beforeAll) {
      for (const setupCommand of setup.beforeAll) {
        await this.executeSetupCommand(setupCommand);
      }
    }
  }

  private async runTeardown(teardown: ContractTeardown): Promise<void> {
    this.logger.log('Running contract test teardown...');
    
    // Run afterAll teardown
    if (teardown.afterAll) {
      for (const teardownCommand of teardown.afterAll) {
        await this.executeTeardownCommand(teardownCommand);
      }
    }
  }

  private async executeSetupCommand(command: string): Promise<void> {
    // Execute setup command (e.g., database setup, mock data creation)
    this.logger.debug(`Executing setup command: ${command}`);
  }

  private async executeTeardownCommand(command: string): Promise<void> {
    // Execute teardown command (e.g., cleanup, data removal)
    this.logger.debug(`Executing teardown command: ${command}`);
  }

  private async generateReport(
    suite: ContractSuite,
    results: ContractTestResult[],
    options: ContractTestOptions,
  ): Promise<void> {
    const reportData = {
      suite: {
        name: suite.name,
        version: suite.version,
        description: suite.description,
      },
      summary: {
        total: results.length,
        passed: results.filter(r => r.passed).length,
        failed: results.filter(r => !r.passed).length,
        totalDuration: results.reduce((sum, r) => sum + r.duration, 0),
      },
      results,
      timestamp: new Date().toISOString(),
    };

    switch (options.reportFormat) {
      case 'json':
        await this.saveJsonReport(reportData);
        break;
      case 'html':
        await this.saveHtmlReport(reportData);
        break;
      case 'junit':
        await this.saveJunitReport(reportData);
        break;
      default:
        await this.saveJsonReport(reportData);
    }

    this.logger.log(`Contract test report generated in ${options.reportFormat} format`);
  }

  private async saveJsonReport(reportData: any): Promise<void> {
    const fs = require('fs');
    const path = require('path');
    const reportPath = path.join(process.cwd(), 'contract-test-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(reportData, null, 2));
  }

  private async saveHtmlReport(reportData: any): Promise<void> {
    const fs = require('fs');
    const path = require('path');
    const reportPath = path.join(process.cwd(), 'contract-test-report.html');
    
    const html = this.generateHtmlReport(reportData);
    fs.writeFileSync(reportPath, html);
  }

  private async saveJunitReport(reportData: any): Promise<void> {
    const fs = require('fs');
    const path = require('path');
    const reportPath = path.join(process.cwd(), 'contract-test-report.xml');
    
    const xml = this.generateJunitReport(reportData);
    fs.writeFileSync(reportPath, xml);
  }

  private generateHtmlReport(reportData: any): string {
    return `
<!DOCTYPE html>
<html>
<head>
    <title>Contract Test Report</title>
    <style>
        body { font-family: Arial, sans-serif; margin: 20px; }
        .header { background-color: #f5f5f5; padding: 20px; border-radius: 5px; }
        .summary { margin: 20px 0; }
        .test-result { margin: 10px 0; padding: 10px; border-radius: 5px; }
        .passed { background-color: #d4edda; border: 1px solid #c3e6cb; }
        .failed { background-color: #f8d7da; border: 1px solid #f5c6cb; }
        .assertions { margin-top: 10px; font-size: 0.9em; }
    </style>
</head>
<body>
    <div class="header">
        <h1>Contract Test Report</h1>
        <p><strong>Suite:</strong> ${reportData.suite.name} v${reportData.suite.version}</p>
        <p><strong>Generated:</strong> ${reportData.timestamp}</p>
    </div>
    
    <div class="summary">
        <h2>Summary</h2>
        <p>Total Tests: ${reportData.summary.total}</p>
        <p>Passed: ${reportData.summary.passed}</p>
        <p>Failed: ${reportData.summary.failed}</p>
        <p>Total Duration: ${reportData.summary.totalDuration}ms</p>
    </div>
    
    <div class="results">
        <h2>Test Results</h2>
        ${reportData.results.map((result: any) => `
            <div class="test-result ${result.passed ? 'passed' : 'failed'}">
                <h3>${result.testName}</h3>
                <p>Status: ${result.passed ? 'PASSED' : 'FAILED'}</p>
                <p>Duration: ${result.duration}ms</p>
                ${result.error ? `<p>Error: ${result.error}</p>` : ''}
                ${result.failedAssertions ? `
                    <div class="assertions">
                        <h4>Failed Assertions:</h4>
                        ${result.failedAssertions.map((assertion: any) => `
                            <p>- ${assertion.message}</p>
                        `).join('')}
                    </div>
                ` : ''}
            </div>
        `).join('')}
    </div>
</body>
</html>`;
  }

  private generateJunitReport(reportData: any): string {
    const testsuite = `
<testsuite name="${reportData.suite.name}" tests="${reportData.summary.total}" failures="${reportData.summary.failed}" time="${reportData.summary.totalDuration / 1000}">
    ${reportData.results.map((result: any) => `
    <testcase name="${result.testName}" time="${result.duration / 1000}">
        ${!result.passed ? `
        <failure message="Test failed">
            ${result.error || result.failedAssertions?.map((a: any) => a.message).join('\\n') || ''}
        </failure>
        ` : ''}
    </testcase>
    `).join('')}
</testsuite>`;

    return `<?xml version="1.0" encoding="UTF-8"?>
${testsuite}`;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Utility methods for creating contract tests
  static createContractTest(config: {
    name: string;
    endpoint: string;
    method: string;
    request?: Partial<ContractRequest>;
    expectedResponse: Partial<ContractResponse>;
    assertions?: Partial<ContractAssertion>[];
  }): ContractTest {
    return {
      name: config.name,
      description: config.name,
      endpoint: config.endpoint,
      method: config.method,
      request: {
        headers: {},
        queryParams: {},
        ...config.request,
      },
      expectedResponse: {
        statusCode: 200,
        ...config.expectedResponse,
      },
      assertions: [
        {
          type: 'status',
          expected: config.expectedResponse.statusCode || 200,
          description: 'Status code should match expected',
        },
        ...(config.assertions || []),
      ],
    };
  }

  static createContractSuite(config: {
    name: string;
    version: string;
    description: string;
    tests: ContractTest[];
    setup?: Partial<ContractSetup>;
    teardown?: Partial<ContractTeardown>;
  }): ContractSuite {
    return {
      name: config.name,
      version: config.version,
      description: config.description,
      tests: config.tests,
      setup: config.setup,
      teardown: config.teardown,
    };
  }
}
