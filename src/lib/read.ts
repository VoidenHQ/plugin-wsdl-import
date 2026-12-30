import type { ReadText } from "./loader";

/** XML names its own encoding; anything else is UTF-8. */
export const decodeXml = (bytes: Uint8Array): string => {
  const [a, b] = bytes;
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const encoding = /<\?xml[^>]*encoding=["']([\w.:-]+)["']/i.exec(start)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
};

/** Files through the app; URLs through its request engine, so proxy and certificate settings apply. */
export const readLocation: ReadText = async (location) => {
  const electron = (window as any).electron;
  if (!/^https?:\/\//i.test(location)) {
    const text = await electron.files.read(location);
    if (text === null || text === undefined) throw new Error("file not found");
    return text;
  }
  const response = await electron.request.sendSecure({ method: "GET", url: location, headers: [], queryParams: [], pathParams: [], metadata: {} });
  // The app reports success by status only; `ok` is not part of an HTTP result.
  const success = response?.status >= 200 && response.status < 300;
  if (success && !response.body) throw new Error("the server sent an empty answer");
  if (!success) throw new Error(response?.error || `the server answered ${response?.status || "nothing"} ${response?.statusText ?? ""}`.trim());
  return decodeXml(new Uint8Array(response.body));
};
