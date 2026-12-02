/** Build identity, stamped in at build time by vite.config.ts. */
export const BUILD = {
  version: __APP_VERSION__,
  time: __BUILD_TIME__,
  id: __BUILD_ID__,
};

export const BUILD_LABEL = `v${BUILD.version} · ${BUILD.id}`;
