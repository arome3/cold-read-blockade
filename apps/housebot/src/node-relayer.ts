// The browser client's '@zama-fhe/sdk/web' relayer, swapped for the Node one when the house bot is built.
import { node } from '@zama-fhe/sdk/node';
export const web = (options?: any) => node(options);
