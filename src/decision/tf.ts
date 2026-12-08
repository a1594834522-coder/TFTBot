// Only what the battle model needs: core + layers on the CPU backend. The full
// @tensorflow/tfjs bundle also pulls WebGL, converter and data (~2.4 MB of the worker).
import {version_cpu} from '@tensorflow/tfjs-backend-cpu';
export * from '@tensorflow/tfjs-core';
export * from '@tensorflow/tfjs-layers';
/** Must be referenced: the backend registers itself as a module side effect, and the
 * package's `sideEffects` list does not cover its Node entry, so a bare import is
 * tree-shaken away by esbuild ("Backend name 'cpu' not found in registry"). */
export const cpuBackendVersion = version_cpu;
