// Imported first by the runtime entry, so these are the first statements the frame runs.
// Defence in depth only: the sandbox response header `Connection-Allowlist: ()` is the real block.
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'RTCDataChannel']) {
  try { delete (window as unknown as Record<string, unknown>)[name]; } catch { /* non-configurable */ }
  try {
    if (name in window) Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  } catch { /* already locked */ }
}

export {};
