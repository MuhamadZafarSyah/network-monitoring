/**
 * Shared constants and default configuration for NetPulse.
 */

export const STORAGE_KEYS = {
  SETTINGS: 'netpulse_settings',
  DEEP_TABS: 'netpulse_deep_tabs',
  CLOSED_TABS: 'netpulse_closed_tabs'
};

export const DEFAULT_SETTINGS = Object.freeze({
  maxRequestsPerTab: 300,
  maxBodyBytes: 1024 * 1024, // 1 MB
  tabCleanupGraceMs: 30000, // 30 seconds
  preserveLog: true,
  capturePaused: false,
  blacklistDomains: []
});

export const SKIP_BODY_MIME_PREFIXES = [
  'image/',
  'video/',
  'audio/',
  'font/'
];

export const SKIP_BODY_MIME_EXACT = [
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/wasm',
  'application/x-protobuf',
  'application/grpc-web+proto'
];

export const STREAMING_MIME_PREFIXES = [
  'text/event-stream'
];

export const MSG_SOURCES = Object.freeze({
  HOOK: '__NETPULSE_HOOK__',
  CONFIG: '__NETPULSE_CONFIG__'
});

export const UI_PORT_NAME = 'netpulse-ui';

export const RESOURCE_GROUPS = Object.freeze({
  FETCH_XHR: 'fetch_xhr',
  DOC: 'doc',
  ASSETS: 'assets',
  WS: 'ws',
  OTHER: 'other'
});
