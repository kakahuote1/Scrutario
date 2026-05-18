import type { ScrutarioPreloadApi } from './preload-api';

declare global {
  interface Window {
    scrutario: any;
  }

  namespace NodeJS {
    interface Process {
      resourcesPath?: string;
    }
  }

  interface Element {
    [key: string]: any;
  }

  interface ChildNode {
    [key: string]: any;
  }

  interface EventTarget {
    [key: string]: any;
  }

  interface File {
    [key: string]: any;
  }

  interface Function {
    timer?: ReturnType<typeof setTimeout>;
  }
}

export {};
