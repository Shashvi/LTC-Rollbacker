import { createRequire } from 'module';
const require = createRequire(import.meta.url);

// Redirect Node.js built-ins to browser-compatible polyfills.
// Required because bitcoinjs-lib's crypto dependencies (cipher-base, readable-stream)
// use `require('stream')` and `require('events')` which esbuild cannot resolve for
// browser targets.
export default [
  {
    name: 'node-built-ins',
    setup(build) {
      build.onResolve({ filter: /^stream$/ }, () => ({
        path: require.resolve('stream-browserify'),
      }));
      build.onResolve({ filter: /^events$/ }, () => ({
        path: require.resolve('events'),
      }));
    },
  },
];
