/**
 * Host half of dsh-cot-zh.
 *
 * Translation, caching, and presentation all run in the browser ({@link ./client.js});
 * this row only makes the package an activated bundle so that its Client module loads.
 * It registers no Service, Tool, or Event, and sends no request from the Host.
 */
export function apply() {}
