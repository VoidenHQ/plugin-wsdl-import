/** Writes SOAP requests as .void files. */
import type { SoapRequest } from "./wsdl";

type Files = {
  createDirectory: (parent: string, name: string) => Promise<string>;
  write: (path: string, content: string) => Promise<unknown>;
};
type RestHelpers = {
  createHeadersTableNode: (rows: Array<[string, string]>) => any;
  createXMLBodyNode: (body: string, contentType: string) => any;
  convertBlocksToVoidFile: (title: string, blocks: any[]) => string;
};

const restHelpers = (): RestHelpers => {
  const helpers = (window as any).__voidenHelpers__?.["voiden-rest-api"];
  if (typeof helpers?.convertBlocksToVoidFile !== "function") throw new Error("Enable the Voiden REST API plugin to import a WSDL.");
  return helpers;
};

/** Safe on every system; Windows also refuses a few device names. */
export const fileName = (name: string): string => {
  const safe = name.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 100) || "unnamed";
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(safe) ? `${safe}-` : safe;
};

export const toVoidFile = (request: SoapRequest): string => {
  const helpers = restHelpers();
  const blocks: any[] = [];
  // Escaped, so that text from the WSDL is not read as Markdown.
  if (request.documentation) blocks.push({ type: "paragraph", text: request.documentation.replace(/[\\`*_~[\]<#]/g, "\\$&") });
  blocks.push(
    { type: "request", content: [{ type: "method", attrs: { method: "POST", importedFrom: "", visible: true }, content: "POST" }, { type: "url", content: request.endpoint }] },
    helpers.createHeadersTableNode(request.headers),
    helpers.createXMLBodyNode(request.body, request.bodyType),
  );
  return helpers.convertBlocksToVoidFile(request.operation, blocks);
};

/** Always creates a new folder, so nothing is overwritten. Returns its name. */
export const writeRequests = async (files: Files, project: string, name: string, requests: SoapRequest[], onProgress?: (done: number) => void): Promise<string> => {
  const contents = requests.map(toVoidFile);
  const root = await files.createDirectory(project, fileName(name));
  const several = new Set(requests.map((r) => `${r.service}/${r.port}`)).size > 1;
  const folders = new Map<string, string>();
  const taken = new Set<string>();

  for (const [i, request] of requests.entries()) {
    let folder = `${project}/${root}`;
    if (several) {
      const port = `${request.service}/${request.port}`;
      if (!folders.has(port)) folders.set(port, await files.createDirectory(folder, fileName(request.port)));
      folder += `/${folders.get(port)}`;
    }
    const base = fileName(request.operation);
    let path = `${folder}/${base}.void`;
    // Compared without case, as macOS and Windows do.
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${folder}/${base}-${n}.void`;
    taken.add(path.toLowerCase());
    await files.write(path, contents[i]);
    onProgress?.(i + 1);
  }
  return root;
};
