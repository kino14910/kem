import { readFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

const cert = readFileSync(
  new URL('./loopback-cert.pem', import.meta.url),
  'utf8',
);
setDefaultCACertificates([...getCACertificates('default'), cert]);

// The packaged Electron fuse discards NODE_EXTRA_CA_CERTS. Add the same
// process-local CA to the real bundled npm child through its Node CLI.
const cli = process.env.KEM_NPM_CLI;
if (cli && process.argv[1] !== cli) {
  const execFile = childProcess.execFile;
  childProcess.execFile = function (file, args, ...rest) {
    if (
      file === process.execPath &&
      Array.isArray(args) &&
      args.includes(cli)
    ) {
      args = ['--import', import.meta.url, ...args];
    }
    return execFile(file, args, ...rest);
  };
  syncBuiltinESMExports();
}
