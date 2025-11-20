const core = require('@actions/core');
const { spawn } = require('child_process');
const { OutputCleaner } = require('../utils/output-cleaner');

/**
 * Cline CLI executor
 * Handles Cline-specific instance management and API configuration
 */
class ClineCLIExecutor {
  constructor() {
    this.outputCleaner = new OutputCleaner();
    this.clineAddress = null;
  }

  /**
   * Execute Cline CLI investigation
   */
  async execute(promptContent) {
    try {
      core.info('Running Cline CLI investigation...');

      // Test if CLI is available
      await this.testCLIAvailable();

      // Create new Cline instance and get address
      await this.createClineInstance();

      // Configure API key
      await this.configureClineAPI();

      // Execute the prompt
      const result = await this.executeClinePrompt(promptContent);

      // Log global state for debugging
      await this.logGlobalState();

      return result || 'Investigation completed, but no output was generated.';

    } catch (error) {
      throw new Error(`Cline CLI execution failed: ${error.message}`);
    }
  }

  /**
   * Test if Cline CLI is available
   */
  async testCLIAvailable() {
    return new Promise((resolve, reject) => {
      const testProcess = spawn('cline', ['version'], { stdio: 'pipe' });
      
      testProcess.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error('Cline CLI not available'));
        }
      });

      testProcess.on('error', (error) => {
        reject(new Error(`Cline CLI test failed: ${error.message}`));
      });
    });
  }

  /**
   * Create new Cline instance and parse address
   */
  async createClineInstance() {
    return new Promise((resolve, reject) => {
      core.info('Creating new Cline instance...');
      
      const instanceProcess = spawn('cline', ['instance', 'new'], { stdio: 'pipe' });
      let output = '';

      instanceProcess.stdout.on('data', (data) => {
        output += data.toString();
      });

      instanceProcess.stderr.on('data', (data) => {
        output += data.toString();
      });

      instanceProcess.on('close', (code) => {
        if (code === 0) {
          // Parse address from output (format: "  Address: 127.0.0.1:36733")
          const addressMatch = output.match(/Address:\s*([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]+/);
          if (addressMatch) {
            this.clineAddress = addressMatch[0].replace('Address:', '').trim();
            core.info(`Cline instance created at address: ${this.clineAddress}`);
            resolve();
          } else {
            reject(new Error('Failed to parse Cline instance address from output'));
          }
        } else {
          reject(new Error(`Failed to create Cline instance, exit code: ${code}`));
        }
      });

      instanceProcess.on('error', (error) => {
        reject(new Error(`Cline instance creation failed: ${error.message}`));
      });
    });
  }

  /**
   * Configure Cline to use AWS Bedrock
   */
  async configureClineAPI() {
    return new Promise((resolve, reject) => {
      core.info('Configuring Cline to use AWS Bedrock...');
      
      const configProcess = spawn('cline', [
        'config', 'set', 'act-mode-api-provider=bedrock',
        '--address', this.clineAddress,
        '-v'
      ], { stdio: 'pipe' });

      let configOutput = '';
      let configError = '';

      configProcess.stdout.on('data', (data) => {
        configOutput += data.toString();
      });

      configProcess.stderr.on('data', (data) => {
        configError += data.toString();
      });

      configProcess.on('close', (code) => {
        if (code === 0) {
          core.info('Cline Bedrock configuration successful');
          core.debug(`Config output: ${configOutput}`);
          resolve();
        } else {
          core.error(`Config stderr: ${configError}`);
          reject(new Error(`Failed to configure Cline Bedrock, exit code: ${code}`));
        }
      });

      configProcess.on('error', (error) => {
        reject(new Error(`Cline Bedrock configuration failed: ${error.message}`));
      });
    });
  }

  /**
   * Execute Cline prompt and parse JSON output
   */
  async executeClinePrompt(promptContent) {
    return new Promise((resolve, reject) => {
      core.info('Executing Cline prompt...');
      
      // Use minimal test prompt to avoid token limits
      const testPrompt = "What is 2+2?";
      core.info(`Using test prompt: ${testPrompt}`);
      
      const clineProcess = spawn('cline', [
        '-y', testPrompt,
        '--mode', 'act',
        '--address', this.clineAddress,
        '-F', 'json'
      ], {
        stdio: 'pipe',
        env: { ...process.env, TERM: 'dumb' }
      });

      let output = '';
      let errorOutput = '';

      // Add timeout to prevent hanging
      const timeout = setTimeout(() => {
        core.warning('Cline process timed out after 2 minutes');
        clineProcess.kill('SIGTERM');
        reject(new Error('Cline process timed out'));
      }, 120000); // 2 minutes

      clineProcess.stdout.on('data', (data) => {
        const chunk = data.toString();
        core.info(`Cline stdout: ${chunk}`);
        output += chunk;
      });

      clineProcess.stderr.on('data', (data) => {
        const chunk = data.toString();
        core.info(`Cline stderr: ${chunk}`);
        errorOutput += chunk;
      });

      clineProcess.on('close', (code) => {
        clearTimeout(timeout);
        if (code === 0) {
          core.info('Cline CLI completed successfully');
          // Parse JSON output for completion_result
          const result = this.parseJSONOutput(output.trim());
          resolve(result);
        } else {
          core.error(`Cline stderr: ${errorOutput}`);
          reject(new Error(`Cline CLI exited with code ${code}`));
        }
      });

      clineProcess.on('error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`Cline execution failed: ${error.message}`));
      });
    });
  }

  /**
   * Log Cline global state for debugging
   */
  async logGlobalState() {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    
    try {
      const globalStatePath = path.join(os.homedir(), '.cline', 'data', 'globalState.json');
      if (fs.existsSync(globalStatePath)) {
        const globalState = fs.readFileSync(globalStatePath, 'utf8');
        core.info(`Cline globalState.json contents: ${globalState}`);
      } else {
        core.warning(`globalState.json not found at ${globalStatePath}`);
      }
    } catch (error) {
      core.warning(`Failed to read globalState.json: ${error.message}`);
    }
  }

  /**
   * Parse JSON output from Cline to extract completion_result
   */
  parseJSONOutput(output) {
    core.debug(`Cline raw output: ${output.length} chars`);
    
    try {
      // Split by lines and find JSON objects
      const lines = output.split('\n');
      for (const line of lines) {
        if (line.trim().startsWith('{')) {
          try {
            const jsonObj = JSON.parse(line.trim());
            if (jsonObj.say === 'completion_result') {
              core.info('Found completion_result in JSON output');
              return jsonObj.text || 'No text in completion result';
            }
          } catch (e) {
            // Skip invalid JSON lines
            continue;
          }
        }
      }
      
      // If no completion_result found, return raw output
      core.warning('No completion_result found in JSON output, returning raw output');
      return output.trim();
    } catch (error) {
      core.warning(`Failed to parse JSON output: ${error.message}`);
      return output.trim();
    }
  }
}

module.exports = { ClineCLIExecutor };