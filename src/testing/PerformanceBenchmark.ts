import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { Worker } from 'worker_threads';
import { writeFileSync, readFileSync } from 'fs';
import { join } from 'path';

export interface BenchmarkConfig {
  name: string;
  description: string;
  baseUrl: string;
  endpoints: BenchmarkEndpoint[];
  loadConfig: LoadConfiguration;
  duration?: number; // seconds
  rampUp?: number; // seconds
  rampDown?: number; // seconds
}

export interface BenchmarkEndpoint {
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  weight?: number; // relative frequency
  headers?: Record<string, string>;
  body?: any;
  queryParams?: Record<string, any>;
  expectedStatusCode?: number;
  timeout?: number;
}

export interface LoadConfiguration {
  concurrentUsers: number;
  requestsPerSecond?: number;
  totalRequests?: number;
  thinkTime?: number; // milliseconds between requests
  keepAlive?: boolean;
}

export interface BenchmarkResult {
  config: BenchmarkConfig;
  summary: BenchmarkSummary;
  endpointResults: EndpointBenchmarkResult[];
  errors: BenchmarkError[];
  timestamp: Date;
  duration: number;
}

export interface BenchmarkSummary {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  requestsPerSecond: number;
  averageResponseTime: number;
  minResponseTime: number;
  maxResponseTime: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  totalBytes: number;
  throughput: number; // bytes per second
}

export interface EndpointBenchmarkResult {
  endpoint: string;
  method: string;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  averageResponseTime: number;
  minResponseTime: number;
  maxResponseTime: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  requestsPerSecond: number;
  errorRate: number;
}

export interface BenchmarkError {
  timestamp: Date;
  endpoint: string;
  method: string;
  error: string;
  statusCode?: number;
  responseTime?: number;
}

export interface PerformanceThreshold {
  averageResponseTime: number;
  p95ResponseTime: number;
  p99ResponseTime: number;
  requestsPerSecond: number;
  errorRate: number; // percentage
}

export interface BenchmarkReport {
  passed: boolean;
  thresholds: PerformanceThreshold;
  actual: BenchmarkSummary;
  violations: ThresholdViolation[];
}

export interface ThresholdViolation {
  metric: keyof PerformanceThreshold;
  expected: number;
  actual: number;
  severity: 'warning' | 'critical';
}

export interface WorkerMessage {
  type: 'start' | 'stop' | 'result' | 'error';
  data?: any;
}

@Injectable()
export class PerformanceBenchmark {
  private readonly logger = new Logger(PerformanceBenchmark.name);
  private activeBenchmarks: Map<string, BenchmarkRunner> = new Map();

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  async runBenchmark(config: BenchmarkConfig): Promise<BenchmarkResult> {
    this.logger.log(`Starting performance benchmark: ${config.name}`);
    
    const runner = new BenchmarkRunner(config, this.httpService);
    this.activeBenchmarks.set(config.name, runner);
    
    try {
      const result = await runner.run();
      this.logger.log(`Benchmark completed: ${config.name}`);
      return result;
    } finally {
      this.activeBenchmarks.delete(config.name);
    }
  }

  async runBenchmarkWithThresholds(
    config: BenchmarkConfig,
    thresholds: PerformanceThreshold,
  ): Promise<BenchmarkReport> {
    const result = await this.runBenchmark(config);
    
    const violations = this.checkThresholds(result.summary, thresholds);
    const passed = violations.filter(v => v.severity === 'critical').length === 0;
    
    return {
      passed,
      thresholds,
      actual: result.summary,
      violations,
    };
  }

  async runConcurrentBenchmarks(configs: BenchmarkConfig[]): Promise<BenchmarkResult[]> {
    this.logger.log(`Running ${configs.length} concurrent benchmarks`);
    
    const promises = configs.map(config => this.runBenchmark(config));
    const results = await Promise.all(promises);
    
    this.logger.log(`All benchmarks completed`);
    return results;
  }

  async stopBenchmark(name: string): Promise<boolean> {
    const runner = this.activeBenchmarks.get(name);
    if (runner) {
      await runner.stop();
      return true;
    }
    return false;
  }

  getActiveBenchmarks(): string[] {
    return Array.from(this.activeBenchmarks.keys());
  }

  private checkThresholds(
    summary: BenchmarkSummary,
    thresholds: PerformanceThreshold,
  ): ThresholdViolation[] {
    const violations: ThresholdViolation[] = [];

    if (summary.averageResponseTime > thresholds.averageResponseTime) {
      violations.push({
        metric: 'averageResponseTime',
        expected: thresholds.averageResponseTime,
        actual: summary.averageResponseTime,
        severity: 'critical',
      });
    }

    if (summary.p95 > thresholds.p95ResponseTime) {
      violations.push({
        metric: 'p95ResponseTime',
        expected: thresholds.p95ResponseTime,
        actual: summary.p95,
        severity: 'critical',
      });
    }

    if (summary.p99 > thresholds.p99ResponseTime) {
      violations.push({
        metric: 'p99ResponseTime',
        expected: thresholds.p99ResponseTime,
        actual: summary.p99,
        severity: 'warning',
      });
    }

    if (summary.requestsPerSecond < thresholds.requestsPerSecond) {
      violations.push({
        metric: 'requestsPerSecond',
        expected: thresholds.requestsPerSecond,
        actual: summary.requestsPerSecond,
        severity: 'critical',
      });
    }

    const errorRate = (summary.failedRequests / summary.totalRequests) * 100;
    if (errorRate > thresholds.errorRate) {
      violations.push({
        metric: 'errorRate',
        expected: thresholds.errorRate,
        actual: errorRate,
        severity: 'critical',
      });
    }

    return violations;
  }

  async saveBenchmarkResult(result: BenchmarkResult, format: 'json' | 'csv' | 'html' = 'json'): Promise<string> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `benchmark-${result.config.name}-${timestamp}`;
    
    switch (format) {
      case 'json':
        return this.saveAsJson(result, filename);
      case 'csv':
        return this.saveAsCsv(result, filename);
      case 'html':
        return this.saveAsHtml(result, filename);
      default:
        return this.saveAsJson(result, filename);
    }
  }

  private async saveAsJson(result: BenchmarkResult, filename: string): Promise<string> {
    const filePath = join(process.cwd(), `${filename}.json`);
    writeFileSync(filePath, JSON.stringify(result, null, 2));
    return filePath;
  }

  private async saveAsCsv(result: BenchmarkResult, filename: string): Promise<string> {
    let csv = 'Endpoint,Method,Requests,Success,Failed,Avg Response Time,P95,P99,RPS,Error Rate\n';
    
    for (const endpointResult of result.endpointResults) {
      csv += `${endpointResult.endpoint},${endpointResult.method},${endpointResult.totalRequests},${endpointResult.successfulRequests},${endpointResult.failedRequests},${endpointResult.averageResponseTime},${endpointResult.p95},${endpointResult.p99},${endpointResult.requestsPerSecond},${endpointResult.errorRate}\n`;
    }
    
    const filePath = join(process.cwd(), `${filename}.csv`);
    writeFileSync(filePath, csv);
    return filePath;
  }

  private async saveAsHtml(result: BenchmarkResult, filename: string): Promise<string> {
    const html = this.generateHtmlReport(result);
    const filePath = join(process.cwd(), `${filename}.html`);
    writeFileSync(filePath, html);
    return filePath;
  }

  private generateHtmlReport(result: BenchmarkResult): string {
    return `
<!DOCTYPE html>
<html>
<head>
    <title>Performance Benchmark Report</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
    <style>
        body { font-family: Arial, sans-serif; margin: 20px; }
        .header { background-color: #f5f5f5; padding: 20px; border-radius: 5px; margin-bottom: 20px; }
        .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; margin-bottom: 20px; }
        .metric { background-color: #fff; padding: 15px; border-radius: 5px; border: 1px solid #ddd; text-align: center; }
        .metric-value { font-size: 2em; font-weight: bold; color: #007bff; }
        .metric-label { color: #666; margin-top: 5px; }
        .chart { margin: 20px 0; }
        .endpoint-results { margin-top: 20px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { padding: 10px; text-align: left; border-bottom: 1px solid #ddd; }
        th { background-color: #f8f9fa; }
        .error { color: #dc3545; }
        .success { color: #28a745; }
    </style>
</head>
<body>
    <div class="header">
        <h1>Performance Benchmark Report</h1>
        <p><strong>Test:</strong> ${result.config.name}</p>
        <p><strong>Description:</strong> ${result.config.description}</p>
        <p><strong>Duration:</strong> ${result.duration} seconds</p>
        <p><strong>Timestamp:</strong> ${result.timestamp.toISOString()}</p>
    </div>
    
    <div class="summary">
        <div class="metric">
            <div class="metric-value">${result.summary.totalRequests}</div>
            <div class="metric-label">Total Requests</div>
        </div>
        <div class="metric">
            <div class="metric-value">${result.summary.requestsPerSecond.toFixed(2)}</div>
            <div class="metric-label">Requests/Second</div>
        </div>
        <div class="metric">
            <div class="metric-value">${result.summary.averageResponseTime.toFixed(2)}ms</div>
            <div class="metric-label">Avg Response Time</div>
        </div>
        <div class="metric">
            <div class="metric-value">${result.summary.p95.toFixed(2)}ms</div>
            <div class="metric-label">95th Percentile</div>
        </div>
        <div class="metric">
            <div class="metric-value ${result.summary.failedRequests > 0 ? 'error' : 'success'}">${result.summary.failedRequests}</div>
            <div class="metric-label">Failed Requests</div>
        </div>
        <div class="metric">
            <div class="metric-value">${((result.summary.failedRequests / result.summary.totalRequests) * 100).toFixed(2)}%</div>
            <div class="metric-label">Error Rate</div>
        </div>
    </div>
    
    <div class="chart">
        <h2>Response Time Distribution</h2>
        <canvas id="responseTimeChart" width="400" height="200"></canvas>
    </div>
    
    <div class="chart">
        <h2>Requests Per Second</h2>
        <canvas id="rpsChart" width="400" height="200"></canvas>
    </div>
    
    <div class="endpoint-results">
        <h2>Endpoint Results</h2>
        <table>
            <thead>
                <tr>
                    <th>Endpoint</th>
                    <th>Method</th>
                    <th>Requests</th>
                    <th>Success Rate</th>
                    <th>Avg Response Time</th>
                    <th>P95</th>
                    <th>P99</th>
                    <th>RPS</th>
                </tr>
            </thead>
            <tbody>
                ${result.endpointResults.map(endpoint => `
                    <tr>
                        <td>${endpoint.endpoint}</td>
                        <td>${endpoint.method}</td>
                        <td>${endpoint.totalRequests}</td>
                        <td>${((endpoint.successfulRequests / endpoint.totalRequests) * 100).toFixed(2)}%</td>
                        <td>${endpoint.averageResponseTime.toFixed(2)}ms</td>
                        <td>${endpoint.p95.toFixed(2)}ms</td>
                        <td>${endpoint.p99.toFixed(2)}ms</td>
                        <td>${endpoint.requestsPerSecond.toFixed(2)}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    </div>
    
    ${result.errors.length > 0 ? `
    <div class="errors">
        <h2>Errors</h2>
        <table>
            <thead>
                <tr>
                    <th>Timestamp</th>
                    <th>Endpoint</th>
                    <th>Error</th>
                    <th>Status Code</th>
                </tr>
            </thead>
            <tbody>
                ${result.errors.slice(0, 100).map(error => `
                    <tr>
                        <td>${error.timestamp.toISOString()}</td>
                        <td>${error.method} ${error.endpoint}</td>
                        <td>${error.error}</td>
                        <td>${error.statusCode || 'N/A'}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    </div>
    ` : ''}
    
    <script>
        // Response Time Chart
        const responseTimeCtx = document.getElementById('responseTimeChart').getContext('2d');
        new Chart(responseTimeCtx, {
            type: 'bar',
            data: {
                labels: ['Average', 'P50', 'P90', 'P95', 'P99', 'Max'],
                datasets: [{
                    label: 'Response Time (ms)',
                    data: [${result.summary.averageResponseTime}, ${result.summary.p50}, ${result.summary.p90}, ${result.summary.p95}, ${result.summary.p99}, ${result.summary.maxResponseTime}],
                    backgroundColor: 'rgba(54, 162, 235, 0.6)',
                    borderColor: 'rgba(54, 162, 235, 1)',
                    borderWidth: 1
                }]
            },
            options: {
                responsive: true,
                scales: {
                    y: {
                        beginAtZero: true,
                        title: {
                            display: true,
                            text: 'Response Time (ms)'
                        }
                    }
                }
            }
        });
        
        // RPS Chart
        const rpsCtx = document.getElementById('rpsChart').getContext('2d');
        new Chart(rpsCtx, {
            type: 'line',
            data: {
                labels: ${JSON.stringify(result.endpointResults.map(e => e.endpoint))},
                datasets: [{
                    label: 'Requests Per Second',
                    data: ${JSON.stringify(result.endpointResults.map(e => e.requestsPerSecond))},
                    backgroundColor: 'rgba(255, 99, 132, 0.2)',
                    borderColor: 'rgba(255, 99, 132, 1)',
                    borderWidth: 2,
                    fill: true
                }]
            },
            options: {
                responsive: true,
                scales: {
                    y: {
                        beginAtZero: true,
                        title: {
                            display: true,
                            text: 'Requests Per Second'
                        }
                    }
                }
            }
        });
    </script>
</body>
</html>`;
  }

  // Utility methods for creating benchmark configurations
  static createBenchmarkConfig(config: {
    name: string;
    description: string;
    baseUrl: string;
    endpoints: Partial<BenchmarkEndpoint>[];
    loadConfig: LoadConfiguration;
    duration?: number;
    rampUp?: number;
    rampDown?: number;
  }): BenchmarkConfig {
    return {
      name: config.name,
      description: config.description,
      baseUrl: config.baseUrl,
      endpoints: config.endpoints.map(ep => ({
        path: ep.path || '/',
        method: ep.method || 'GET',
        weight: ep.weight || 1,
        headers: ep.headers || {},
        body: ep.body,
        queryParams: ep.queryParams || {},
        expectedStatusCode: ep.expectedStatusCode || 200,
        timeout: ep.timeout || 10000,
      })),
      loadConfig: config.loadConfig,
      duration: config.duration || 60,
      rampUp: config.rampUp || 10,
      rampDown: config.rampDown || 10,
    };
  }
}

class BenchmarkRunner {
  private readonly logger = new Logger(BenchmarkRunner.name);
  private isRunning = false;
  private startTime: number;
  private responseTimes: number[] = [];
  private errors: BenchmarkError[] = [];
  private endpointStats: Map<string, EndpointStats> = new Map();
  private workers: Worker[] = [];

  constructor(
    private readonly config: BenchmarkConfig,
    private readonly httpService: HttpService,
  ) {}

  async run(): Promise<BenchmarkResult> {
    this.isRunning = true;
    this.startTime = Date.now();
    
    try {
      // Initialize endpoint statistics
      for (const endpoint of this.config.endpoints) {
        const key = `${endpoint.method} ${endpoint.path}`;
        this.endpointStats.set(key, new EndpointStats());
      }

      // Run the benchmark
      if (this.config.loadConfig.concurrentUsers > 1) {
        await this.runConcurrentLoad();
      } else {
        await this.runSingleUserLoad();
      }

      const duration = (Date.now() - this.startTime) / 1000;
      
      return this.generateResult(duration);
    } finally {
      this.cleanup();
    }
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    this.cleanup();
  }

  private async runSingleUserLoad(): Promise<void> {
    const endTime = this.startTime + (this.config.duration || 60) * 1000;
    let requestCount = 0;
    
    while (this.isRunning && Date.now() < endTime) {
      if (this.config.loadConfig.totalRequests && requestCount >= this.config.loadConfig.totalRequests) {
        break;
      }

      await this.executeRandomRequest();
      requestCount++;

      if (this.config.loadConfig.thinkTime) {
        await this.sleep(this.config.loadConfig.thinkTime);
      }
    }
  }

  private async runConcurrentLoad(): Promise<void> {
    const promises: Promise<void>[] = [];
    const users = this.config.loadConfig.concurrentUsers;
    
    for (let i = 0; i < users; i++) {
      promises.push(this.runUserLoad(i));
    }
    
    await Promise.all(promises);
  }

  private async runUserLoad(userId: number): Promise<void> {
    const endTime = this.startTime + (this.config.duration || 60) * 1000;
    const rampUpDelay = (this.config.rampUp || 10) * 1000 / this.config.loadConfig.concurrentUsers * userId;
    
    // Ramp up
    if (rampUpDelay > 0) {
      await this.sleep(rampUpDelay);
    }
    
    let requestCount = 0;
    
    while (this.isRunning && Date.now() < endTime) {
      if (this.config.loadConfig.totalRequests) {
        const maxRequestsPerUser = Math.ceil(this.config.loadConfig.totalRequests / this.config.loadConfig.concurrentUsers);
        if (requestCount >= maxRequestsPerUser) {
          break;
        }
      }

      await this.executeRandomRequest();
      requestCount++;

      if (this.config.loadConfig.thinkTime) {
        await this.sleep(this.config.loadConfig.thinkTime);
      }
    }
  }

  private async executeRandomRequest(): Promise<void> {
    const endpoint = this.selectRandomEndpoint();
    const startTime = Date.now();
    
    try {
      const url = `${this.config.baseUrl}${endpoint.path}`;
      const config: any = {
        method: endpoint.method,
        url,
        timeout: endpoint.timeout || 10000,
        headers: endpoint.headers || {},
      };

      if (endpoint.queryParams) {
        config.params = endpoint.queryParams;
      }

      if (['POST', 'PUT', 'PATCH'].includes(endpoint.method) && endpoint.body) {
        config.data = endpoint.body;
      }

      await firstValueFrom(this.httpService.request(config));
      
      const responseTime = Date.now() - startTime;
      this.recordSuccess(endpoint, responseTime);
      
    } catch (error) {
      const responseTime = Date.now() - startTime;
      this.recordError(endpoint, error, responseTime);
    }
  }

  private selectRandomEndpoint(): BenchmarkEndpoint {
    const totalWeight = this.config.endpoints.reduce((sum, ep) => sum + (ep.weight || 1), 0);
    let random = Math.random() * totalWeight;
    
    for (const endpoint of this.config.endpoints) {
      random -= (endpoint.weight || 1);
      if (random <= 0) {
        return endpoint;
      }
    }
    
    return this.config.endpoints[0];
  }

  private recordSuccess(endpoint: BenchmarkEndpoint, responseTime: number): void {
    this.responseTimes.push(responseTime);
    
    const key = `${endpoint.method} ${endpoint.path}`;
    const stats = this.endpointStats.get(key);
    if (stats) {
      stats.recordSuccess(responseTime);
    }
  }

  private recordError(endpoint: BenchmarkEndpoint, error: any, responseTime: number): void {
    this.errors.push({
      timestamp: new Date(),
      endpoint: endpoint.path,
      method: endpoint.method,
      error: error.message || 'Unknown error',
      statusCode: error.response?.status,
      responseTime,
    });
    
    const key = `${endpoint.method} ${endpoint.path}`;
    const stats = this.endpointStats.get(key);
    if (stats) {
      stats.recordError(responseTime);
    }
  }

  private generateResult(duration: number): BenchmarkResult {
    const summary = this.calculateSummary();
    const endpointResults = this.calculateEndpointResults();
    
    return {
      config: this.config,
      summary,
      endpointResults,
      errors: this.errors,
      timestamp: new Date(this.startTime),
      duration,
    };
  }

  private calculateSummary(): BenchmarkSummary {
    if (this.responseTimes.length === 0) {
      return {
        totalRequests: 0,
        successfulRequests: 0,
        failedRequests: 0,
        requestsPerSecond: 0,
        averageResponseTime: 0,
        minResponseTime: 0,
        maxResponseTime: 0,
        p50: 0,
        p90: 0,
        p95: 0,
        p99: 0,
        totalBytes: 0,
        throughput: 0,
      };
    }

    const sortedTimes = [...this.responseTimes].sort((a, b) => a - b);
    const totalRequests = this.responseTimes.length + this.errors.length;
    const successfulRequests = this.responseTimes.length;
    const failedRequests = this.errors.length;
    
    return {
      totalRequests,
      successfulRequests,
      failedRequests,
      requestsPerSecond: totalRequests / duration,
      averageResponseTime: this.responseTimes.reduce((a, b) => a + b, 0) / this.responseTimes.length,
      minResponseTime: sortedTimes[0],
      maxResponseTime: sortedTimes[sortedTimes.length - 1],
      p50: this.getPercentile(sortedTimes, 50),
      p90: this.getPercentile(sortedTimes, 90),
      p95: this.getPercentile(sortedTimes, 95),
      p99: this.getPercentile(sortedTimes, 99),
      totalBytes: 0, // Would need to track actual response sizes
      throughput: 0, // bytes per second
    };
  }

  private calculateEndpointResults(): EndpointBenchmarkResult[] {
    const results: EndpointBenchmarkResult[] = [];
    
    for (const [key, stats] of this.endpointStats) {
      const [method, path] = key.split(' ');
      const result = stats.calculateResult(method, path, duration);
      results.push(result);
    }
    
    return results;
  }

  private getPercentile(sortedArray: number[], percentile: number): number {
    const index = Math.ceil((percentile / 100) * sortedArray.length) - 1;
    return sortedArray[Math.max(0, index)];
  }

  private cleanup(): void {
    this.workers.forEach(worker => worker.terminate());
    this.workers = [];
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

class EndpointStats {
  private responseTimes: number[] = [];
  private errorCount = 0;

  recordSuccess(responseTime: number): void {
    this.responseTimes.push(responseTime);
  }

  recordError(responseTime: number): void {
    this.errorCount++;
  }

  calculateResult(method: string, path: string, totalDuration: number): EndpointBenchmarkResult {
    const totalRequests = this.responseTimes.length + this.errorCount;
    const successfulRequests = this.responseTimes.length;
    const failedRequests = this.errorCount;
    
    if (totalRequests === 0) {
      return {
        endpoint: path,
        method,
        totalRequests: 0,
        successfulRequests: 0,
        failedRequests: 0,
        averageResponseTime: 0,
        minResponseTime: 0,
        maxResponseTime: 0,
        p50: 0,
        p90: 0,
        p95: 0,
        p99: 0,
        requestsPerSecond: 0,
        errorRate: 0,
      };
    }

    const sortedTimes = [...this.responseTimes].sort((a, b) => a - b);
    
    return {
      endpoint: path,
      method,
      totalRequests,
      successfulRequests,
      failedRequests,
      averageResponseTime: this.responseTimes.reduce((a, b) => a + b, 0) / this.responseTimes.length,
      minResponseTime: sortedTimes[0],
      maxResponseTime: sortedTimes[sortedTimes.length - 1],
      p50: this.getPercentile(sortedTimes, 50),
      p90: this.getPercentile(sortedTimes, 90),
      p95: this.getPercentile(sortedTimes, 95),
      p99: this.getPercentile(sortedTimes, 99),
      requestsPerSecond: totalRequests / totalDuration,
      errorRate: (failedRequests / totalRequests) * 100,
    };
  }

  private getPercentile(sortedArray: number[], percentile: number): number {
    const index = Math.ceil((percentile / 100) * sortedArray.length) - 1;
    return sortedArray[Math.max(0, index)];
  }
}
