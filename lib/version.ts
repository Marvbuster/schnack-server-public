/** Server API version — synchron mit package.json halten (via /wrap). */
export const API_VERSION = '0.16.1';

/** Minimum Client-Version die der Server akzeptiert.
 *  Clients darunter bekommen 426 Upgrade Required.
 *  Nur ändern bei Breaking API Changes. */
export const MIN_CLIENT_VERSION = '0.9.0';
