import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-archive-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
mkdirSync(join(dir, 'data', 'repos'), { recursive: true });
const { app } = await import('./app.ts');
const { containsSecret } = await import('./services/project-archive.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

function write(root: string, file: string, content = `${file}\n`) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

async function createProject(root: string) {
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const response = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Local demo', repo_path: root } });
  assert.equal(response.statusCode, 201);
  return response.json().id as number;
}

const download = (id: number) => app.inject({ method: 'GET', url: `/api/projects/${id}/archive` });

/** Minimal reader following the central directory, as unzip tools do. */
function unzip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const files: Record<string, string> = {};
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const length = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const content = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(at + 20)));
    assert.equal(crc32(content), zip.readUInt32LE(at + 16));
    assert.equal(content.length, zip.readUInt32LE(at + 24));
    files[zip.toString('utf8', at + 46, at + 46 + length)] = content.toString();
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

test('downloads the working files of a local project without ignored, private or credential files', async () => {
  const root = join(dir, 'data', 'repos', 'local');
  const id = await createProject(root);
  write(root, '.gitignore', 'ignored/\n*.log\n');
  write(root, 'src/app.js', 'old\n');
  write(root, 'deleted.txt');
  write(root, 'forced.log');
  execFileSync('git', ['add', '.gitignore', 'src/app.js', 'deleted.txt'], { cwd: root });
  execFileSync('git', ['add', '-f', 'forced.log'], { cwd: root });
  write(root, 'src/app.js', 'modified\n');
  rmSync(join(root, 'deleted.txt'));
  write(root, 'untracked ü.txt');
  for (const file of ['ignored/a.txt', 'debug.log', '.env', 'sub/.env.local', '.darkfab/project.json', 'sub/.darkfab/x', '.ssh/config', 'a/.aws/x',
    '.config/x', '.codex/x', '.claude/x', '.gnupg/x', '.npmrc', '.netrc', 'credentials.json', 'my-service-account.json', 'id_ed25519', 'certs/server.pem', 'tls.KEY']) write(root, file);
  write(dir, 'outside/secret.txt');
  symlinkSync(join(dir, 'outside', 'secret.txt'), join(root, 'file-link'));
  symlinkSync(join(dir, 'outside'), join(root, 'dir-link'));
  execFileSync('mkfifo', [join(root, 'pipe')]);

  const response = await download(id);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['content-type'], 'application/zip');
  assert.match(String(response.headers['content-disposition']), /^attachment; filename="Local-demo-.*\.zip"$/);
  assert.match(String(response.headers['x-export-time']), /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  const files = unzip(response.rawPayload);
  assert.deepEqual(Object.keys(files).sort(), ['.gitignore', 'src/app.js', 'untracked ü.txt']);
  assert.equal(files['src/app.js'], 'modified\n');
  assert.ok(!response.rawPayload.includes(dir), 'no host paths');

  // The archive opens with a standard tool, where one is installed.
  const zip = join(dir, 'export.zip');
  writeFileSync(zip, response.rawPayload);
  try {
    execFileSync('unzip', ['-q', zip, '-d', join(dir, 'unpacked')], { stdio: 'pipe' });
    assert.equal(readFileSync(join(dir, 'unpacked', 'src', 'app.js'), 'utf8'), 'modified\n');
  } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
});

test('refuses the whole export for secret content and hard links', async () => {
  const root = join(dir, 'data', 'repos', 'unsafe');
  const id = await createProject(root);
  write(root, 'config.js', `const k = "${'ghp_' + 'a1'.repeat(20)}";\n`);
  let response = await download(id);
  assert.equal(response.statusCode, 422);
  assert.match(response.json().error, /config\.js appears to contain a secret/);
  assert.ok(!response.body.includes('a1a1'));

  write(root, 'config.js', 'fine\n');
  write(dir, 'elsewhere.txt');
  linkSync(join(dir, 'elsewhere.txt'), join(root, 'linked.txt'));
  response = await download(id);
  assert.equal(response.statusCode, 422);
  assert.match(response.json().error, /Hard linked/);
});

test('detects password and token assignments, but not references or placeholders', () => {
  const password = 'correcthorsebatterystaple';
  for (const [file, content] of [
    ['settings.txt', `password="${password}"\n`], ['settings.txt', `password=${password}\r\n`],
    ['app.ini', 'DB_PASSWORD = correct horse\n'], ['app.yml', `db:\n  password: ${password}\n`],
    ['config.json', `{"password": "${password}"}`], ['a.py', "PASSWORD = 'x1'\n"],
    ['a.ts', `const password: string = "${password}";`], ['a.js', `config["password"] = '${password}';`],
    ['a.xml', `<password>${password}</password>`], ['env.sample', `CLIENT_SECRET=${password}`],
    ['a.js', `const apiKey = '${password}';`], ['app.env.txt', `token=${password.repeat(40)}`], ['a.ts', `token = '${password.repeat(40)}'`],
    ['db.txt', `postgres://app:${password}@db/app`],
    ...['b', 'B', 'r', 'u', 'f', 'rb', 'Br', 'fr'].map(prefix => ['settings.py', `password = ${prefix}"${password}"`]),
    ['settings.py', `password: bytes = b'${password}'`], ['settings.py', `password: Optional[str] = "${password}"`],
    ['settings.py', `password = """${password}"""`], ['settings.py', `password = (b"${password}")`],
    ['settings.py', `password = bytes("${password}", "utf-8")`], ['settings.py', `password = os.getenv("DB_PASSWORD", "${password}")`],
    ['settings.py', `config = {b"password": b"${password}"}`], ['a.ts', `const password = process.env.DB_PASSWORD || '${password}';`],
    ['a.c', `const char password[] = L"${password}";`], ['a.cs', `var password = @"${password}";`],
    ['a.rs', `const PASSWORD: &str = r#"${password}"#;`], ['a.go', `var password string = "${password}"`],
    ['a.go', `password := []byte("${password}")`], ['a.java', `String password = new String("${password}");`],
    ...['12345678901234567890', '1234', '-12345678', '0xDEADBEEF', '1_234_567', '123456789n', '12345678L', '(12345678)',
      'int("12345678")', 'int(12345678)', 'os.getenv("DB_PASSWORD", 12345678)'].map(value => ['settings.py', `password = ${value}`]),
    ['settings.py', 'password: int = 12345678901234567890'], ['settings.py', 'connect(password=12345678)'],
    ['a.ts', 'const config = { password: 12345678901234567890 };'], ['a.go', 'var password int64 = 12345678'],
    ['a.json', '{"password": 12345678901234567890}'], ['a.py', 'API_KEY = 12345678901234567890'],
    ['a.yml', 'password: hunter2 # production']
  ]) assert.ok(containsSecret(Buffer.from(content), file), `${file}: ${content}`);
  assert.ok(containsSecret(Buffer.from(`password="${password}"`, 'utf16le'), 'settings.txt'), 'UTF-16');
  for (const [file, content] of [
    ['a.ts', 'const password = req.body.password;\ninterface A { token: string }\nif (password === "") return;'],
    ['a.tsx', '<input type="password" autoComplete="current-password" value={password} />'],
    ['a.sh', 'PASSWORD=$DB_PASSWORD\nTOKEN="${TOKEN}"\n'], ['a.yml', 'password: ${DB_PASSWORD}\ntoken: <your token>\nsecret: null\n'],
    ['README.md', 'Password: enter the one you chose.\n'], ['a.json', '{"password": ""}'],
    ['a.py', 'password = os.getenv("DB_PASSWORD")\npassword = os.environ["DB_PASSWORD"]\npassword = b""\npassword = input("Password: ")'],
    ['a.ts', 'const password = process.env.DB_PASSWORD || "";\nif (typeof password === "string") use(password);'],
['a.txt', 'https://example.com:8080/@user'],
    ['a.py', 'password_min_length = 12\nif password == 1234: pass\ntoken = 0\nmax_token = 4096'],
    ['a.ts', 'const password = passwords[0];\nconst token = tokens.at(12345678);']
  ]) assert.ok(!containsSecret(Buffer.from(content), file), `${file}: ${content}`);
});

test('refuses to export a plain password in a settings file', async () => {
  const root = join(dir, 'data', 'repos', 'password');
  const id = await createProject(root);
  for (const [file, content] of [['settings.txt', 'password="correcthorsebatterystaple"\n'], ['settings.py', 'password = b"correcthorsebatterystaple"\n'], ['settings.py', 'password = 12345678901234567890\n']]) {
    write(root, file, content);
    const response = await download(id);
    assert.equal(response.statusCode, 422);
    assert.ok(response.json().error.includes(`${file} appears to contain a secret`), response.body);
    assert.ok(!/correcthorse|1234567890/.test(response.body));
    rmSync(join(root, file));
  }
});

test('reports an error without a managed checkout', async () => {
  const outside = await createProject(join(dir, 'not-managed'));
  assert.equal((await download(outside)).statusCode, 409);

  const root = join(dir, 'data', 'repos', 'gone');
  const id = await createProject(root);
  rmSync(root, { recursive: true });
  const response = await download(id);
  assert.equal(response.statusCode, 409);
  assert.match(response.json().error, /No managed Docker checkout/);
  assert.equal((await download(9999)).statusCode, 404);
});
