declare module 'pg-copy-streams' {
  import type { Readable, Writable } from 'stream';
  import type { Submittable } from 'pg';
  export function from(txt: string): Writable & Submittable;
  export function to(txt: string): Readable & Submittable;
}
