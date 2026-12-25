const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');

const app=fs.readFileSync(path.join(__dirname,'..','public','app.js'),'utf8');

test('review history export button is wired to CSV export',()=>{
  assert.ok(app.includes('data-action="export-history"]'));
  assert.ok(app.includes("exportHistory(b.dataset.action==='export-json'?'json':'csv')"));
});

test('project planner has one timeline renderer',()=>{
  const definitions=app.match(/^function drawExecutionPlan\(plan\)\{/gm)||[];
  assert.equal(definitions.length,1);
});

const css=fs.readFileSync(path.join(__dirname,'..','public','styles.css'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8');

test('dialog opener uses showModal, never recurses',()=>{
  assert.ok(app.includes('d.showModal()'));
  assert.ok(!app.includes('if(d&&!d.open)openDialog(d)'));
});

test('no external font import blocked by CSP',()=>{
  assert.ok(!css.includes('fonts.googleapis.com'));
});

test('dark mode toggle and tokens exist',()=>{
  assert.ok(html.includes('data-action="theme"'));
  assert.ok(css.includes('[data-theme="dark"]'));
  assert.ok(app.includes('lablink-theme'));
});

test('availability filter and mobile bottom nav exist',()=>{
  assert.ok(app.includes('availability-filter'));
  assert.ok(html.includes('bottom-nav'));
});
