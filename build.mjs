// Собирает всё в один файл ib_helper.html: код, стили, чтение PDF и пример.
// Если рядом лежит my/rules.json, дополнительно собирает личную версию my/ib_helper.html (в git она не попадает).
import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

async function make(out, rules) {
const { outputFiles } = await build({
  entryPoints: ['src/ui.js'], bundle: true, write: false, format: 'esm', minify: true, charset: 'utf8',
  target: ['chrome115', 'safari16.4', 'firefox115'], external: ['node:*', 'fs', 'url', 'module', 'canvas'], legalComments: 'none',
  plugins: [{ name: 'demo', setup(b) {
    b.onResolve({ filter: /^demo-pdf$/ }, () => ({ path: 'demo', namespace: 'demo' }));
    b.onLoad({ filter: /.*/, namespace: 'demo' }, () => ({ contents: readFileSync('tests/fixtures/demo.pdf'), loader: 'binary' }));
    b.onResolve({ filter: /^my-rules$/ }, () => ({ path: 'rules', namespace: 'rules' }));
    b.onLoad({ filter: /.*/, namespace: 'rules' }, () => ({ contents: rules, loader: 'json' }));
  } }],
});
const js = outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const html = readFileSync('src/app.html', 'utf8')
  .replace('/*STYLE*/', () => readFileSync('src/style.css', 'utf8'))
  .replace('/*SCRIPT*/', () => '/* Внутри: PDF.js, Mozilla Foundation, Apache License 2.0 */\n' + js);
writeFileSync(out, html);
console.log(`${out}: ${(html.length / 1e6).toFixed(1)} МБ`);
}

await make('ib_helper.html', '{"rules":[]}');
if (existsSync('my/rules.json')) await make('my/ib_helper.html', readFileSync('my/rules.json', 'utf8'));
