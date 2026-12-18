// Sends the latest app changes to everyone using the installed test apps
// (the APKs from `eas build --profile preview` / `preview-pro`). They get the
// update the next time they open the app, then use it from the open after.
//
//   npm run share -- "What changed, in a few words"
//
// Only screens, text and logic travel this way. A new phone capability (a
// new native library, permissions, the app icon) needs a new APK instead.
const { spawnSync } = require('node:child_process');

// The command runs through the shell (npx needs it on Windows), so the message
// keeps only letters, numbers and plain punctuation: nothing the shell could
// treat as a command.
const message =
  process.argv
    .slice(2)
    .join(' ')
    .replace(/[^\p{L}\p{M}\p{N} .,:!?()-]/gu, '')
    .trim() || 'Latest changes';

const APPS = [
  { label: 'Handyman (customer)', channel: 'preview', variant: '' },
  { label: 'Handyman Pro', channel: 'preview-pro', variant: 'pro' },
];

for (const app of APPS) {
  console.log(`\n=== Sending to ${app.label} ===\n`);
  const env = { ...process.env, APP_VARIANT: app.variant };
  const result = spawnSync(
    'npx',
    [
      'eas-cli@latest',
      'update',
      '--channel',
      app.channel,
      '--environment',
      'preview',
      '--message',
      `"${message}"`,
      '--non-interactive',
    ],
    { stdio: 'inherit', shell: true, env },
  );
  if (result.status !== 0) {
    console.error(`\nSending to ${app.label} failed. Nothing more was sent.`);
    process.exit(result.status ?? 1);
  }
}

console.log('\nDone. Testers get the changes the next time they open each app.');
