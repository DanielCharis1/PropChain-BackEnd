import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export interface TestSpec {
  endpoint: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  description: string;
  parameters: TestParameter[];
  requestBody?: TestRequestBody;
  responses: TestResponse[];
  headers?: Record<string, string>;
  authentication?: TestAuthentication;
}

export interface TestParameter {
  name: string;
  in: 'path' | 'query' | 'header';
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  required: boolean;
  description: string;
  example?: any;
  validation?: ValidationRule[];
}

export interface TestRequestBody {
  contentType: string;
  schema: any;
  example?: any;
  required: boolean;
}

export interface TestResponse {
  statusCode: number;
  description: string;
  schema?: any;
  example?: any;
}

export interface TestAuthentication {
  type: 'bearer' | 'apikey' | 'basic' | 'oauth2';
  required: boolean;
  description?: string;
}

export interface ValidationRule {
  type: 'required' | 'min' | 'max' | 'pattern' | 'enum' | 'custom';
  value?: any;
  message: string;
}

export interface GeneratedTest {
  name: string;
  description: string;
  endpoint: string;
  method: string;
  testCode: string;
  assertions: Assertion[];
  setup?: string;
  teardown?: string;
}

export interface Assertion {
  type: 'status' | 'header' | 'body' | 'response_time' | 'custom';
  expected: any;
  description: string;
}

export interface TestGenerationOptions {
  includeAuthentication: boolean;
  generateEdgeCases: boolean;
  includePerformanceTests: boolean;
  testFramework: 'jest' | 'mocha' | 'supertest';
  outputFormat: 'typescript' | 'javascript';
  includeMockData: boolean;
}

@Injectable()
export class TestGenerator {
  private readonly logger = new Logger(TestGenerator.name);

  constructor(private readonly configService: ConfigService) {}

  async generateTestsFromSwagger(
    swaggerDoc: any,
    options: TestGenerationOptions,
  ): Promise<GeneratedTest[]> {
    this.logger.log('Generating tests from Swagger documentation...');
    
    const tests: GeneratedTest[] = [];
    
    for (const [path, pathItem] of Object.entries(swaggerDoc.paths)) {
      for (const [method, operation] of Object.entries(pathItem as any)) {
        if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) {
          const testSpec = this.parseSwaggerOperation(path, method, operation as any);
          const generatedTests = await this.generateTestsFromSpec(testSpec, options);
          tests.push(...generatedTests);
        }
      }
    }

    this.logger.log(`Generated ${tests.length} tests from Swagger documentation`);
    return tests;
  }

  async generateTestsFromOpenAPI(
    openAPIDoc: any,
    options: TestGenerationOptions,
  ): Promise<GeneratedTest[]> {
    this.logger.log('Generating tests from OpenAPI specification...');
    
    const tests: GeneratedTest[] = [];
    
    for (const [path, pathItem] of Object.entries(openAPIDoc.paths)) {
      for (const [method, operation] of Object.entries(pathItem as any)) {
        if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) {
          const testSpec = this.parseOpenAPIOperation(path, method, operation as any);
          const generatedTests = await this.generateTestsFromSpec(testSpec, options);
          tests.push(...generatedTests);
        }
      }
    }

    this.logger.log(`Generated ${tests.length} tests from OpenAPI specification`);
    return tests;
  }

  private parseSwaggerOperation(path: string, method: string, operation: any): TestSpec {
    return {
      endpoint: path,
      method: method.toUpperCase() as any,
      description: operation.description || operation.summary || `${method} ${path}`,
      parameters: this.parseParameters(operation.parameters || []),
      requestBody: this.parseRequestBody(operation.parameters || []),
      responses: this.parseResponses(operation.responses || {}),
      headers: this.parseHeaders(operation.parameters || []),
      authentication: this.parseAuthentication(operation.security || []),
    };
  }

  private parseOpenAPIOperation(path: string, method: string, operation: any): TestSpec {
    return {
      endpoint: path,
      method: method.toUpperCase() as any,
      description: operation.description || operation.summary || `${method} ${path}`,
      parameters: this.parseOpenAPIParameters(operation.parameters || []),
      requestBody: this.parseOpenAPIRequestBody(operation.requestBody),
      responses: this.parseOpenAPIResponses(operation.responses || {}),
      headers: this.parseOpenAPIHeaders(operation.parameters || []),
      authentication: this.parseOpenAPIAuthentication(operation.security || []),
    };
  }

  private parseParameters(parameters: any[]): TestParameter[] {
    return parameters
      .filter(param => param.in !== 'body')
      .map(param => ({
        name: param.name,
        in: param.in,
        type: param.type || this.inferType(param.schema),
        required: param.required || false,
        description: param.description || '',
        example: param.example,
        validation: this.parseValidation(param),
      }));
  }

  private parseOpenAPIParameters(parameters: any[]): TestParameter[] {
    return parameters
      .filter(param => param.in !== 'body')
      .map(param => ({
        name: param.name,
        in: param.in,
        type: param.schema?.type || this.inferType(param.schema),
        required: param.required || false,
        description: param.description || '',
        example: param.example,
        validation: this.parseOpenAPIValidation(param),
      }));
  }

  private parseRequestBody(parameters: any[]): TestRequestBody | undefined {
    const bodyParam = parameters.find(param => param.in === 'body');
    if (!bodyParam) return undefined;

    return {
      contentType: 'application/json',
      schema: bodyParam.schema,
      example: bodyParam.example,
      required: bodyParam.required || false,
    };
  }

  private parseOpenAPIRequestBody(requestBody: any): TestRequestBody | undefined {
    if (!requestBody) return undefined;

    const content = requestBody.content || {};
    const jsonContent = content['application/json'] || content['application/x-www-form-urlencoded'];
    
    if (!jsonContent) return undefined;

    return {
      contentType: Object.keys(content)[0],
      schema: jsonContent.schema,
      example: jsonContent.example,
      required: requestBody.required || false,
    };
  }

  private parseResponses(responses: any): TestResponse[] {
    return Object.entries(responses).map(([statusCode, response]: [string, any]) => ({
      statusCode: parseInt(statusCode),
      description: response.description || '',
      schema: response.schema,
      example: response.example,
    }));
  }

  private parseOpenAPIResponses(responses: any): TestResponse[] {
    return Object.entries(responses).map(([statusCode, response]: [string, any]) => {
      const content = response.content || {};
      const jsonContent = content['application/json'] || content['application/x-www-form-urlencoded'];
      
      return {
        statusCode: parseInt(statusCode),
        description: response.description || '',
        schema: jsonContent?.schema,
        example: jsonContent?.example,
      };
    }));
  }

  private parseHeaders(parameters: any[]): Record<string, string> {
    const headers: Record<string, string> = {};
    parameters
      .filter(param => param.in === 'header')
      .forEach(param => {
        headers[param.name] = param.example || '';
      });
    return headers;
  }

  private parseOpenAPIHeaders(parameters: any[]): Record<string, string> {
    const headers: Record<string, string> = {};
    parameters
      .filter(param => param.in === 'header')
      .forEach(param => {
        headers[param.name] = param.example || '';
      });
    return headers;
  }

  private parseAuthentication(security: any[]): TestAuthentication | undefined {
    if (!security || security.length === 0) return undefined;

    const securityScheme = security[0];
    const schemeName = Object.keys(securityScheme)[0];
    
    return {
      type: 'bearer', // Default, should be configured based on swagger definitions
      required: true,
      description: `Authentication required using ${schemeName}`,
    };
  }

  private parseOpenAPIAuthentication(security: any[]): TestAuthentication | undefined {
    if (!security || security.length === 0) return undefined;

    const securityScheme = security[0];
    const schemeName = Object.keys(securityScheme)[0];
    
    return {
      type: 'bearer', // Default, should be configured based on OpenAPI definitions
      required: true,
      description: `Authentication required using ${schemeName}`,
    };
  }

  private parseValidation(param: any): ValidationRule[] {
    const rules: ValidationRule[] = [];
    
    if (param.required) {
      rules.push({ type: 'required', message: `${param.name} is required` });
    }
    
    if (param.minimum !== undefined) {
      rules.push({ type: 'min', value: param.minimum, message: `${param.name} must be at least ${param.minimum}` });
    }
    
    if (param.maximum !== undefined) {
      rules.push({ type: 'max', value: param.maximum, message: `${param.name} must be at most ${param.maximum}` });
    }
    
    if (param.pattern) {
      rules.push({ type: 'pattern', value: param.pattern, message: `${param.name} must match pattern ${param.pattern}` });
    }
    
    if (param.enum) {
      rules.push({ type: 'enum', value: param.enum, message: `${param.name} must be one of ${param.enum.join(', ')}` });
    }
    
    return rules;
  }

  private parseOpenAPIValidation(param: any): ValidationRule[] {
    const rules: ValidationRule[] = [];
    const schema = param.schema || {};
    
    if (param.required) {
      rules.push({ type: 'required', message: `${param.name} is required` });
    }
    
    if (schema.minimum !== undefined) {
      rules.push({ type: 'min', value: schema.minimum, message: `${param.name} must be at least ${schema.minimum}` });
    }
    
    if (schema.maximum !== undefined) {
      rules.push({ type: 'max', value: schema.maximum, message: `${param.name} must be at most ${schema.maximum}` });
    }
    
    if (schema.pattern) {
      rules.push({ type: 'pattern', value: schema.pattern, message: `${param.name} must match pattern ${schema.pattern}` });
    }
    
    if (schema.enum) {
      rules.push({ type: 'enum', value: schema.enum, message: `${param.name} must be one of ${schema.enum.join(', ')}` });
    }
    
    return rules;
  }

  private inferType(schema: any): 'string' | 'number' | 'boolean' | 'array' | 'object' {
    if (!schema) return 'string';
    
    if (schema.type) return schema.type;
    if (schema.$ref) return 'object';
    if (schema.properties) return 'object';
    if (schema.items) return 'array';
    
    return 'string';
  }

  private async generateTestsFromSpec(spec: TestSpec, options: TestGenerationOptions): Promise<GeneratedTest[]> {
    const tests: GeneratedTest[] = [];
    
    // Generate happy path test
    tests.push(this.generateHappyPathTest(spec, options));
    
    // Generate authentication tests if required
    if (options.includeAuthentication && spec.authentication?.required) {
      tests.push(this.generateAuthTest(spec, options));
    }
    
    // Generate validation tests
    tests.push(...this.generateValidationTests(spec, options));
    
    // Generate edge case tests
    if (options.generateEdgeCases) {
      tests.push(...this.generateEdgeCaseTests(spec, options));
    }
    
    // Generate performance tests
    if (options.includePerformanceTests) {
      tests.push(this.generatePerformanceTest(spec, options));
    }
    
    return tests;
  }

  private generateHappyPathTest(spec: TestSpec, options: TestGenerationOptions): GeneratedTest {
    const testName = `${this.sanitizeName(spec.method)}_${this.sanitizeName(spec.endpoint)}_success`;
    const testCode = this.generateHappyPathTestCode(spec, options);
    const assertions = this.generateHappyPathAssertions(spec);
    
    return {
      name: testName,
      description: `Test successful ${spec.method} ${spec.endpoint}`,
      endpoint: spec.endpoint,
      method: spec.method,
      testCode,
      assertions,
    };
  }

  private generateAuthTest(spec: TestSpec, options: TestGenerationOptions): GeneratedTest {
    const testName = `${this.sanitizeName(spec.method)}_${this.sanitizeName(spec.endpoint)}_unauthorized`;
    const testCode = this.generateAuthTestCode(spec, options);
    const assertions = [
      { type: 'status' as const, expected: 401, description: 'Should return 401 Unauthorized' },
    ];
    
    return {
      name: testName,
      description: `Test unauthorized access to ${spec.method} ${spec.endpoint}`,
      endpoint: spec.endpoint,
      method: spec.method,
      testCode,
      assertions,
    };
  }

  private generateValidationTests(spec: TestSpec, options: TestGenerationOptions): GeneratedTest[] {
    const tests: GeneratedTest[] = [];
    
    for (const param of spec.parameters) {
      if (param.required) {
        const testName = `${this.sanitizeName(spec.method)}_${this.sanitizeName(spec.endpoint)}_missing_${param.name}`;
        const testCode = this.generateMissingParamTestCode(spec, param, options);
        const assertions = [
          { type: 'status' as const, expected: 400, description: 'Should return 400 Bad Request' },
        ];
        
        tests.push({
          name: testName,
          description: `Test missing required parameter ${param.name}`,
          endpoint: spec.endpoint,
          method: spec.method,
          testCode,
          assertions,
        });
      }
    }
    
    return tests;
  }

  private generateEdgeCaseTests(spec: TestSpec, options: TestGenerationOptions): GeneratedTest[] {
    const tests: GeneratedTest[] = [];
    
    // Test with empty request body for POST/PUT
    if (['POST', 'PUT', 'PATCH'].includes(spec.method) && spec.requestBody?.required) {
      const testName = `${this.sanitizeName(spec.method)}_${this.sanitizeName(spec.endpoint)}_empty_body`;
      const testCode = this.generateEmptyBodyTestCode(spec, options);
      const assertions = [
        { type: 'status' as const, expected: 400, description: 'Should return 400 Bad Request' },
      ];
      
      tests.push({
        name: testName,
        description: `Test with empty request body`,
        endpoint: spec.endpoint,
        method: spec.method,
        testCode,
        assertions,
      });
    }
    
    return tests;
  }

  private generatePerformanceTest(spec: TestSpec, options: TestGenerationOptions): GeneratedTest {
    const testName = `${this.sanitizeName(spec.method)}_${this.sanitizeName(spec.endpoint)}_performance`;
    const testCode = this.generatePerformanceTestCode(spec, options);
    const assertions = [
      { type: 'response_time' as const, expected: 1000, description: 'Response time should be under 1000ms' },
    ];
    
    return {
      name: testName,
      description: `Test performance of ${spec.method} ${spec.endpoint}`,
      endpoint: spec.endpoint,
      method: spec.method,
      testCode,
      assertions,
    };
  }

  private generateHappyPathTestCode(spec: TestSpec, options: TestGenerationOptions): string {
    const framework = options.testFramework;
    const hasAuth = options.includeAuthentication && spec.authentication?.required;
    const hasBody = ['POST', 'PUT', 'PATCH'].includes(spec.method) && spec.requestBody;
    const hasParams = spec.parameters.filter(p => p.in === 'path').length > 0;
    const hasQuery = spec.parameters.filter(p => p.in === 'query').length > 0;
    
    let code = '';
    
    if (framework === 'jest') {
      code += `it('should handle ${spec.method} ${spec.endpoint} successfully', async () => {\n`;
      code += `  const startTime = Date.now();\n`;
      
      if (hasAuth) {
        code += `  const token = await getAuthToken(); // Implement authentication\n`;
      }
      
      let requestLine = `  const response = await request(app)`;
      requestLine += `.${spec.method.toLowerCase()}('${spec.endpoint}')`;
      
      if (hasAuth) {
        requestLine += `.set('Authorization', 'Bearer ' + token)`;
      }
      
      if (hasQuery) {
        const queryParams = spec.parameters.filter(p => p.in === 'query');
        queryParams.forEach(param => {
          if (param.example !== undefined) {
            requestLine += `.query('${param.name}', ${JSON.stringify(param.example)})`;
          }
        });
      }
      
      if (hasBody && spec.requestBody?.example) {
        requestLine += `.send(${JSON.stringify(spec.requestBody.example, null, 2)})`;
      }
      
      requestLine += ';';
      code += requestLine + '\n';
      
      code += `  const endTime = Date.now();\n`;
      code += `  const responseTime = endTime - startTime;\n\n`;
      
      code += `  expect(response.status).toBe(200);\n`;
      code += `  expect(responseTime).toBeLessThan(1000);\n`;
      
      if (hasBody) {
        code += `  expect(response.body).toBeDefined();\n`;
      }
      
      code += `});\n`;
    }
    
    return code;
  }

  private generateAuthTestCode(spec: TestSpec, options: TestGenerationOptions): string {
    const framework = options.testFramework;
    
    let code = '';
    
    if (framework === 'jest') {
      code += `it('should return 401 without authentication', async () => {\n`;
      code += `  const response = await request(app).${spec.method.toLowerCase()}('${spec.endpoint}');\n`;
      code += `  expect(response.status).toBe(401);\n`;
      code += `});\n`;
    }
    
    return code;
  }

  private generateMissingParamTestCode(spec: TestSpec, param: TestParameter, options: TestGenerationOptions): string {
    const framework = options.testFramework;
    
    let code = '';
    
    if (framework === 'jest') {
      code += `it('should return 400 when missing ${param.name}', async () => {\n`;
      
      let requestLine = `  const response = await request(app).${spec.method.toLowerCase()}('${this.endpointWithoutParam(spec.endpoint, param.name)}')`;
      
      if (options.includeAuthentication && spec.authentication?.required) {
        requestLine += `.set('Authorization', 'Bearer ' + validToken)`;
      }
      
      requestLine += ';';
      code += requestLine + '\n';
      
      code += `  expect(response.status).toBe(400);\n`;
      code += `});\n`;
    }
    
    return code;
  }

  private generateEmptyBodyTestCode(spec: TestSpec, options: TestGenerationOptions): string {
    const framework = options.testFramework;
    
    let code = '';
    
    if (framework === 'jest') {
      code += `it('should return 400 with empty body', async () => {\n`;
      
      let requestLine = `  const response = await request(app).${spec.method.toLowerCase()}('${spec.endpoint}')`;
      
      if (options.includeAuthentication && spec.authentication?.required) {
        requestLine += `.set('Authorization', 'Bearer ' + validToken)`;
      }
      
      requestLine += `.send({});`;
      code += requestLine + '\n';
      
      code += `  expect(response.status).toBe(400);\n`;
      code += `});\n`;
    }
    
    return code;
  }

  private generatePerformanceTestCode(spec: TestSpec, options: TestGenerationOptions): string {
    const framework = options.testFramework;
    
    let code = '';
    
    if (framework === 'jest') {
      code += `it('should meet performance requirements', async () => {\n`;
      code += `  const iterations = 100;\n`;
      code += `  const responseTimes: number[] = [];\n\n`;
      
      code += `  for (let i = 0; i < iterations; i++) {\n`;
      code += `    const startTime = Date.now();\n`;
      
      let requestLine = `    const response = await request(app).${spec.method.toLowerCase()}('${spec.endpoint}')`;
      
      if (options.includeAuthentication && spec.authentication?.required) {
        requestLine += `.set('Authorization', 'Bearer ' + validToken)`;
      }
      
      requestLine += ';';
      code += requestLine + '\n';
      
      code += `    const endTime = Date.now();\n`;
      code += `    responseTimes.push(endTime - startTime);\n`;
      code += `  }\n\n`;
      
      code += `  const avgResponseTime = responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length;\n`;
      code += `  expect(avgResponseTime).toBeLessThan(1000);\n`;
      code += `});\n`;
    }
    
    return code;
  }

  private generateHappyPathAssertions(spec: TestSpec): Assertion[] {
    const assertions: Assertion[] = [];
    
    // Status code assertion
    const successResponse = spec.responses.find(r => r.statusCode >= 200 && r.statusCode < 300);
    if (successResponse) {
      assertions.push({
        type: 'status',
        expected: successResponse.statusCode,
        description: `Should return ${successResponse.statusCode}`,
      });
    } else {
      assertions.push({
        type: 'status',
        expected: 200,
        description: 'Should return 200 OK',
      });
    }
    
    // Response time assertion
    assertions.push({
      type: 'response_time',
      expected: 1000,
      description: 'Response time should be under 1000ms',
    });
    
    return assertions;
  }

  private endpointWithoutParam(endpoint: string, paramName: string): string {
    return endpoint.replace(`{${paramName}}`, '').replace(/\/$/, '');
  }

  private sanitizeName(name: string): string {
    return name.replace(/[^a-zA-Z0-9]/g, '_');
  }

  async saveTestsToFile(tests: GeneratedTest[], filePath: string): Promise<void> {
    const content = this.generateTestFileContent(tests);
    writeFileSync(filePath, content, 'utf8');
    this.logger.log(`Tests saved to ${filePath}`);
  }

  private generateTestFileContent(tests: GeneratedTest[]): string {
    let content = `import request from 'supertest';\n`;
    content += `import { app } from '../src/app';\n`;
    content += `import { getAuthToken } from './helpers/auth';\n\n`;
    
    // Group tests by endpoint
    const testsByEndpoint = tests.reduce((acc, test) => {
      const key = `${test.method} ${test.endpoint}`;
      if (!acc[key]) acc[key] = [];
      acc[key].push(test);
      return acc;
    }, {} as Record<string, GeneratedTest[]>);
    
    for (const [endpoint, endpointTests] of Object.entries(testsByEndpoint)) {
      content += `describe('${endpoint}', () => {\n`;
      
      for (const test of endpointTests) {
        content += test.testCode + '\n';
      }
      
      content += `});\n\n`;
    }
    
    return content;
  }
}
