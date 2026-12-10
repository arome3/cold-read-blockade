// The dstack guest agent inside a Phala CVM: keys that never leave the machine, and TDX quotes.
import http from 'node:http';
import fs from 'node:fs';
import { type Hex, keccak256 } from 'viem';

const SOCKETS = ['/var/run/dstack.sock', '/run/dstack.sock', '/var/run/dstack/dstack.sock', '/run/dstack/dstack.sock'];
export const socket = SOCKETS.find((s) => fs.existsSync(s));

function call(path: string, body: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const r = http.request({ socketPath: socket, path, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(d));
        } catch {
          reject(new Error(`dstack ${path}: ${d.slice(0, 200)}`));
        }
      });
    });
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
}

/** A private key derived by the machine's key service for this app and path: the same on every boot of this
 *  app, and readable by nobody outside it. */
export async function deriveKey(path: string): Promise<Hex> {
  const r = await call('/GetKey', { path, purpose: 'blockade-house-seat' });
  return keccak256(`0x${String(r.key).replace(/^0x/, '')}` as Hex);
}

/** A TDX quote over 64 bytes of report data. */
export async function quote(reportData: Hex): Promise<{ quote: Hex; eventLog: string }> {
  const r = await call('/GetQuote', { report_data: reportData.replace(/^0x/, '') });
  return { quote: `0x${String(r.quote).replace(/^0x/, '')}` as Hex, eventLog: r.event_log };
}

export async function info(): Promise<any> {
  return call('/Info', {});
}
