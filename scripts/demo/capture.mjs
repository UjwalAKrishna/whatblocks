// Runs the built CLI on examples/shop and writes website/demo-data.json.
// All terminal output in the demo comes from these runs. They query the public npm registry.
import { fileURLToPath } from 'node:url';
import { runCommand, writeDemoData } from './capture-helpers.mjs';

const fromRepo = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

async function whatblocks(args, expectedCode) {
  const result = await runCommand(process.execPath, [fromRepo('dist/cli.js'), ...args], {
    cwd: fromRepo('examples/shop'),
  });
  if (result.code !== expectedCode) {
    throw new Error(`Expected exit code ${expectedCode}, got ${result.code}\n${result.output}`);
  }
  return result;
}

const report = await whatblocks(['react@19'], 1);
const json = await whatblocks(['react@19', '--json'], 1);
const node = await whatblocks(['node@24'], 0);

const { blockers } = JSON.parse(json.stdout);
const names = (test) => blockers.filter(test).map((item) => `${item.name}\n`).join('');
const stuck = names((item) => item.status === 'none');
const reallyStuck = names((item) => item.status === 'none' && item.droppedBy.length === 0);

const command = (text) => ({ type: 'command', text });
const output = (text) => ({ type: 'output', text });
const pause = (ms) => ({ type: 'pause', ms });

const section = report.output.split('\n\n').at(-2);

await writeDemoData(fromRepo('website/demo-data.json'), {
  product: 'whatblocks',
  tagline: 'See which packages block a major upgrade.',
  install: 'npx whatblocks react@19',
  url: 'https://whatblocks.pages.dev',
  accent: '#ff8a4c',
  og: { command: 'npx whatblocks react@19', text: section },
  scenes: [
    {
      title: 'Ask before you upgrade',
      caption: 'Eight packages need a newer release. Four have none that accepts React 19.',
      hold: 13000,
      steps: [command('npx whatblocks react@19'), output(report.output)],
    },
    {
      title: 'Find the ones without a fix',
      caption: 'Two of the four go away when react-datepicker is upgraded. The other two do not.',
      hold: 6000,
      steps: [
        command(`npx whatblocks react@19 --json | jq -r '.blockers[] | select(.status=="none") | .name'`),
        output(stuck),
        pause(1500),
        command(`npx whatblocks react@19 --json | jq -r '.blockers[] | select(.status=="none" and .droppedBy==[]) | .name'`),
        output(reallyStuck),
      ],
    },
    {
      title: 'Check a Node.js version',
      caption: 'node@24 compares engines.node. Exit code 0 means nothing blocks.',
      hold: 5000,
      steps: [command('npx whatblocks node@24'), output(node.output), pause(800), command('echo "exit code $?"'), output(`exit code ${node.code}\n`)],
    },
  ],
});
