# Development

Use Node.js 26.

```sh
npm ci --ignore-scripts
npm test
npm run build
```

The build type-checks TypeScript and writes the static site to `dist/`.

With Google Chrome installed, run `npm run test:browser` against the local build or `FLAG_TEST_URL=https://flags.lynas.dev/ npm run test:browser` against production.

## Review scheduling

FSRS uses one 10-minute learning step, one 10-minute relearning step, and 90% target retention with fuzz disabled. Correct answers count as Good; wrong answers and skips count as Again. A correct first answer is due in two days. Missed flags rejoin the regular review draw when due, never in a separate retry queue. Existing due dates and history are preserved on load.