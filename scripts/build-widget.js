import {build} from 'esbuild';

const shared = {
  bundle: true,
  target: 'es2022',
  legalComments: 'eof',
  sourcemap: true,
  logLevel: 'warning',
};

await build({
  ...shared,
  entryPoints: ['src/widget/star-rating.js'],
  format: 'iife',
  outfile: 'dist/star-rating.js',
  minify: true,
});
await build({
  ...shared,
  entryPoints: ['src/widget/star-rating.js'],
  format: 'esm',
  outfile: 'dist/star-rating.esm.js',
  minify: true,
});
await build({
  ...shared,
  entryPoints: ['src/widget/react.js'],
  format: 'esm',
  outfile: 'dist/react.js',
  external: ['react'],
  minify: true,
});
