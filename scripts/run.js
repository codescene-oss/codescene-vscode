#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { requiredDevtoolsVersion } = require('./cli-config.js');

const root = path.join(__dirname, '..');
const logDir = path.join(root, '.logs');
const stampDir = path.join(logDir, 'stamps');
const heartbeatMs = Number(process.env.RUN_HEARTBEAT_SECONDS || 30) * 1000;
const timeoutOverrideSec = Number(process.env.RUN_TIMEOUT_SECONDS || 0);
const tailLineCount = 60;
const pipeGraceMs = 1000;

let activeChild = null;

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function relative(p) {
  return path.relative(root, p).split(path.sep).join('/');
}

function displayArg(arg) {
  if (arg === process.execPath) return 'node';
  return path.isAbsolute(arg) && arg.startsWith(root) ? relative(arg) : arg;
}

function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function packageBin(pkg, entry) {
  return path.join(root, 'node_modules', pkg, entry);
}

function nodeStep(name, script, args, timeoutSec, env = {}) {
  return { name, command: [process.execPath, script, ...args], timeoutSec, env };
}

function inProcessStep(name, run) {
  return { name, run };
}

function readStamp(key) {
  const file = path.join(stampDir, key);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}

function writeStamp(key, value) {
  fs.mkdirSync(stampDir, { recursive: true });
  fs.writeFileSync(path.join(stampDir, key), value);
}

function removeStamp(key) {
  fs.rmSync(path.join(stampDir, key), { force: true });
}

function pinnedDownload(step, key, dir, overrideEnv) {
  const overridden = () => Boolean((process.env[overrideEnv] ?? '').trim()) && process.env[overrideEnv] !== 'false';
  return {
    ...step,
    upToDate: () => !overridden() && fs.existsSync(path.join(root, dir)) && readStamp(key) === requiredDevtoolsVersion,
    onSuccess: () => (overridden() ? removeStamp(key) : writeStamp(key, requiredDevtoolsVersion)),
  };
}

const steps = {
  commitlint: () =>
    nodeStep('commitlint', packageBin('@commitlint/cli', 'cli.js'), ['--from', 'main', '--to', 'HEAD', '--verbose'], 60),
  eslint: () => nodeStep('eslint', packageBin('eslint', 'bin/eslint.js'), ['src', '--max-warnings=0'], 300),
  tsc: () => nodeStep('tsc', packageBin('typescript', 'bin/tsc'), ['-p', './'], 300),
  tscNoEmit: () => nodeStep('tsc', packageBin('typescript', 'bin/tsc'), ['-p', './', '--noEmit'], 300),
  esbuild: () => nodeStep('esbuild', path.join(root, 'esbuild.js'), [], 300),
  esbuildOnly: () => nodeStep('esbuild', path.join(root, 'esbuild.js'), [], 180, { CS_BUILD_SKIP_CHECKS: 'true' }),
  updatecwf: () => nodeStep('update CWF', path.join(__dirname, 'update-cwf.js'), [], 600),
  updateagent: () =>
    nodeStep('update cs-agent', path.join(__dirname, 'update-cs-agent.js'), process.env.FORCE ? ['--force'] : [], 300),
  cleanOut: () => inProcessStep('clean out', () => fs.rmSync(path.join(root, 'out'), { recursive: true, force: true })),
  checkCwf: () =>
    inProcessStep('check CWF', () => {
      if (!process.env.CI && !fs.existsSync(path.join(root, 'cs-cwf', 'index.html'))) {
        throw new Error('CWF files missing. Run: make updatecwf');
      }
    }),
  contract: () =>
    pinnedDownload(
      nodeStep('fetch contract', path.join(__dirname, 'fetch-contract.js'), [], 300),
      'contract',
      'cs-ide-contract',
      'CS_IDE_CONTRACT_BUNDLE'
    ),
  cli: () =>
    pinnedDownload(
      nodeStep('bundle CLI', path.join(__dirname, 'bundle-cli-for-current-platform.js'), [], 600),
      `cli-${process.platform}-${process.arch}`,
      `cs-${process.platform}-${process.arch}`,
      'CS_IDE_USE_LOCAL_DISTRIBUTION'
    ),
  mocha: (grep, timeoutSec) =>
    nodeStep('mocha', packageBin('mocha', 'bin/mocha.js'), ['--no-color', ...(grep ? ['--grep', grep] : [])], timeoutSec),
};

function testPreparation() {
  return [steps.cleanOut(), steps.checkCwf(), steps.contract(), steps.cli(), steps.tsc(), steps.esbuildOnly()];
}

function requireTestName() {
  const name = (process.env.TEST ?? '').trim();
  if (!name) {
    throw new Error("TEST is required. Usage: make test1 TEST='test name'");
  }
  return name;
}

const tasks = {
  lint: () => [steps.commitlint(), steps.eslint()],
  tsc: () => [steps.tscNoEmit()],
  build: () => [steps.updatecwf(), steps.updateagent(), steps.esbuild()],
  updatecwf: () => [steps.updatecwf()],
  updateagent: () => [steps.updateagent()],
  clean: () => [steps.cleanOut()],
  pretest: () => [...testPreparation(), steps.eslint()],
  test1: () => [...testPreparation(), steps.mocha(requireTestName(), 900)],
  test: () => [...testPreparation(), steps.mocha(null, 1800)],
};

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function lastLine(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 100) : null;
}

function createOutputTracker(logPath) {
  const stream = fs.createWriteStream(logPath);
  const tracker = { bytes: 0, lastOutputAt: Date.now(), lastLine: null, stream };
  tracker.write = (chunk) => {
    stream.write(chunk);
    tracker.bytes += chunk.length;
    tracker.lastOutputAt = Date.now();
    tracker.lastLine = lastLine(chunk.toString()) ?? tracker.lastLine;
  };
  tracker.close = () => new Promise((resolve) => stream.end(resolve));
  return tracker;
}

function heartbeat(step, startedAt, tracker) {
  const now = Date.now();
  const idle = now - tracker.lastOutputAt;
  const parts = [formatDuration(now - startedAt), `log ${formatSize(tracker.bytes)}`];
  if (idle >= heartbeatMs) parts.push(`no output for ${formatDuration(idle)}`);
  const last = tracker.lastLine ? `, last: ${tracker.lastLine}` : '';
  console.log(`      still running ${step.name} (${parts.join(', ')}${last})`);
}

function spawnStep(step) {
  const [command, ...args] = step.command;
  return spawn(command, args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...step.env },
  });
}

function releasePipesAfterExit(child) {
  setTimeout(() => {
    child.stdout.destroy();
    child.stderr.destroy();
    if (process.platform !== 'win32') killTree(child);
  }, pipeGraceMs).unref();
}

function runCommand(step, tracker) {
  const timeoutSec = timeoutOverrideSec || step.timeoutSec;
  return new Promise((resolve) => {
    const child = spawnStep(step);
    activeChild = child;
    let outcome = null;
    let streamsOpen = 2;
    const finish = () => {
      if (outcome && streamsOpen === 0) {
        activeChild = null;
        resolve(outcome);
      }
    };
    const timer = setTimeout(() => {
      outcome = { status: 'timeout', timeoutSec };
      killTree(child);
      releasePipesAfterExit(child);
    }, timeoutSec * 1000);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', tracker.write);
      stream.on('close', () => {
        streamsOpen -= 1;
        finish();
      });
    }
    child.on('error', (error) => {
      clearTimeout(timer);
      outcome = outcome ?? { status: 'failed', detail: error.message };
      streamsOpen = 0;
      finish();
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      outcome = outcome ?? (code === 0 ? { status: 'ok' } : { status: 'failed', detail: signal ?? `exit ${code}` });
      releasePipesAfterExit(child);
      finish();
    });
  });
}

async function runInProcess(step, tracker) {
  try {
    await step.run();
    return { status: 'ok' };
  } catch (error) {
    tracker.write(Buffer.from(`${error.message}\n`));
    return { status: 'failed', detail: error.message };
  }
}

function printTail(logPath) {
  const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length > tailLineCount) {
    console.log(`      ... last ${tailLineCount} of ${lines.length} lines:`);
  }
  for (const line of lines.slice(-tailLineCount)) console.log(line);
}

function describeFailure(step, outcome) {
  if (outcome.status === 'timeout') {
    return `TIMEOUT ${step.name}: killed after the ${formatDuration(outcome.timeoutSec * 1000)} limit`;
  }
  return `Failed ${step.name} (${outcome.detail})`;
}

async function runStep(step, label) {
  if (step.upToDate?.()) {
    console.log(`${label} Skipped ${step.name} (up to date)`);
    return true;
  }
  const logPath = path.join(logDir, `${slug(step.name)}.log`);
  console.log(`${label} Running ${step.name}... (log: ${relative(logPath)})`);
  const startedAt = Date.now();
  const tracker = createOutputTracker(logPath);
  const pulse = setInterval(() => heartbeat(step, startedAt, tracker), heartbeatMs);
  const outcome = step.run ? await runInProcess(step, tracker) : await runCommand(step, tracker);
  clearInterval(pulse);
  await tracker.close();
  const elapsed = formatDuration(Date.now() - startedAt);
  if (outcome.status === 'ok') {
    step.onSuccess?.();
    console.log(`${label} Finished ${step.name} in ${elapsed}`);
    return true;
  }
  console.log(`${label} ${describeFailure(step, outcome)}, ran ${elapsed}`);
  if (step.command) console.log(`      command: ${step.command.map(displayArg).join(' ')}`);
  printTail(logPath);
  console.log(`      full log: ${relative(logPath)}`);
  return false;
}

function warnOnNodeVersion() {
  const nvmrc = path.join(root, '.nvmrc');
  if (!fs.existsSync(nvmrc)) return;
  const wanted = fs.readFileSync(nvmrc, 'utf8').trim().replace(/^v/, '').split('.')[0];
  const actual = process.versions.node.split('.')[0];
  if (wanted && wanted !== actual) {
    console.log(`warning: Node ${process.versions.node} is active but .nvmrc asks for ${wanted}`);
  }
}

async function runTask(taskName) {
  const plan = tasks[taskName]();
  fs.mkdirSync(logDir, { recursive: true });
  warnOnNodeVersion();
  const startedAt = Date.now();
  for (const [index, step] of plan.entries()) {
    const ok = await runStep(step, `[${index + 1}/${plan.length}]`);
    if (!ok) {
      console.log(`${taskName} failed after ${formatDuration(Date.now() - startedAt)}`);
      return 1;
    }
  }
  console.log(`${taskName} succeeded in ${formatDuration(Date.now() - startedAt)}`);
  return 0;
}

function onInterrupt() {
  if (activeChild) killTree(activeChild);
  console.log('interrupted');
  process.exit(130);
}

async function main() {
  const taskName = process.argv[2];
  if (!tasks[taskName]) {
    console.error(`Usage: node scripts/run.js <${Object.keys(tasks).join('|')}>`);
    return 2;
  }
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onInterrupt);
  try {
    return await runTask(taskName);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

main().then((code) => process.exit(code));
