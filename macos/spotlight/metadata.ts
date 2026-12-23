// Spotlight's Search Privacy list through Metadata.framework's private calls,
// the ones System Settings uses. They run as the user, where writing the list's
// plist directly needs Full Disk Access even as root.

import { dlopen, FFIType, ptr } from "bun:ffi";
import type { Pointer } from "bun:ffi";

const CORE_FOUNDATION = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
const METADATA = "/System/Library/Frameworks/CoreServices.framework/Frameworks/Metadata.framework/Metadata";
const UTF8 = 0x08_00_01_00;
const PATH_MAX = 4096;

function openCoreFoundation() {
  return dlopen(CORE_FOUNDATION, {
    CFArrayGetCount: { args: [FFIType.ptr], returns: FFIType.i64 },
    CFArrayGetValueAtIndex: { args: [FFIType.ptr, FFIType.i64], returns: FFIType.ptr },
    CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
    CFStringCreateWithCString: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
    CFStringGetCString: { args: [FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.u32], returns: FFIType.bool },
  }).symbols;
}

function openMetadata() {
  const { _MDCopyExclusionList: copyExclusionList, _MDSetExclusion: setExclusion } = dlopen(METADATA, {
    _MDCopyExclusionList: { args: [], returns: FFIType.ptr },
    _MDSetExclusion: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
  }).symbols;
  return { copyExclusionList, setExclusion };
}

export interface PrivacyList {
  read(): string[];
  add(path: string): void;
}

export function privacyList(): PrivacyList {
  const cf = openCoreFoundation();
  const md = openMetadata();

  function string(ref: Pointer): string {
    const buffer = Buffer.alloc(PATH_MAX);
    if (!cf.CFStringGetCString(ref, ptr(buffer), PATH_MAX, UTF8)) {
      throw new Error("an exclusion path is not a string");
    }
    return buffer.toString("utf8", 0, buffer.indexOf(0));
  }

  return {
    read() {
      const list = md.copyExclusionList();
      if (list === null) {
        return [];
      }
      try {
        const paths: string[] = [];
        const count = Number(cf.CFArrayGetCount(list));
        for (let i = 0; i < count; i++) {
          const item = cf.CFArrayGetValueAtIndex(list, i);
          if (item !== null) {
            paths.push(string(item));
          }
        }
        return paths;
      } finally {
        cf.CFRelease(list);
      }
    },

    add(path) {
      const ref = cf.CFStringCreateWithCString(null, ptr(Buffer.from(`${path}\0`)), UTF8);
      if (ref === null) {
        throw new Error(`cannot make a CFString of ${path}`);
      }
      try {
        md.setExclusion(ref, 1);
      } finally {
        cf.CFRelease(ref);
      }
    },
  };
}
