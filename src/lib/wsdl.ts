/** Turns a loaded WSDL into one ready-to-send SOAP request per operation. */
import type { LoadedWsdl } from "./loader";
import { Namespaces, SchemaSet } from "./schema";
import { attr, child, children, key, resolveQName, WSDL } from "./xml";

export type SoapVersion = "1.1" | "1.2";

export type SoapRequest = {
  id: string;
  service: string;
  port: string;
  operation: string;
  version: SoapVersion;
  endpoint: string;
  headers: Array<[string, string]>;
  /** Content type of the body block. The full one, with SOAP 1.2's action, is in `headers`. */
  bodyType: "text/xml" | "application/xml";
  body: string;
  documentation?: string;
  /** The same operation is already offered by an earlier port (usually SOAP 1.1 next to 1.2). */
  duplicate: boolean;
};

export type SoapApi = { name: string; requests: SoapRequest[]; warnings: string[] };

const SOAP: Record<string, { version: SoapVersion; envelope: string }> = {
  "http://schemas.xmlsoap.org/wsdl/soap/": { version: "1.1", envelope: "http://schemas.xmlsoap.org/soap/envelope/" },
  "http://schemas.xmlsoap.org/wsdl/soap12/": { version: "1.2", envelope: "http://www.w3.org/2003/05/soap-envelope" },
};
const soapNs = (el: Element | undefined) => Object.keys(SOAP).find((ns) => child(el, ns, "binding"));

const documentation = (el: Element | undefined) => child(el, WSDL, "documentation")?.textContent?.replace(/\s+/g, " ").trim() || undefined;

/** The first `name` element of the SOAP namespace, also inside a MIME multipart description. */
const soapPart = (el: Element | undefined, ns: string, name: string) => el && Array.from(el.getElementsByTagNameNS(ns, name));

export const buildSoapApi = (wsdl: LoadedWsdl): SoapApi => {
  const warnings = [...wsdl.warnings];
  const schemas = new SchemaSet(wsdl.schemas);

  const index = (kind: string) => {
    const map = new Map<string, Element>();
    for (const root of wsdl.definitions) {
      for (const el of children(root, WSDL, kind)) map.set(key({ ns: attr(root, "targetNamespace") ?? "", name: attr(el, "name") ?? "" }), el);
    }
    return map;
  };
  const messages = index("message");
  const portTypes = index("portType");
  const bindings = index("binding");
  const lookup = (map: Map<string, Element>, el: Element, name: string | undefined) => (name ? map.get(key(resolveQName(el, name))) : undefined);

  const parts = (message: Element | undefined) => children(message, WSDL, "part");
  const samplePart = (part: Element, ns: Namespaces, encoded: boolean): string => {
    const element = attr(part, "element");
    const type = attr(part, "type");
    if (element) return schemas.element(resolveQName(part, element), ns);
    return schemas.typed(attr(part, "name") ?? "part", type ? resolveQName(part, type) : { ns: "", name: "" }, ns, encoded);
  };

  const envelope = (soap: string, operation: Element, abstract: Element | undefined, style: string): string => {
    const ns = new Namespaces({ soapenv: SOAP[soap].envelope });
    const input = child(operation, WSDL, "input");
    const body = soapPart(input, soap, "body")?.[0];
    const encoded = !!body && attr(body, "use") === "encoded";

    const headers = (soapPart(input, soap, "header") ?? []).flatMap((h) => {
      const part = parts(lookup(messages, h, attr(h, "message"))).find((p) => attr(p, "name") === attr(h, "part"));
      return part ? [samplePart(part, ns, attr(h, "use") === "encoded")] : [];
    });

    const inputRef = child(abstract, WSDL, "input");
    const message = inputRef && lookup(messages, inputRef, attr(inputRef, "message"));
    const only = body && attr(body, "parts")?.trim().split(/\s+/);
    const headerParts = (soapPart(input, soap, "header") ?? []).filter((h) => lookup(messages, h, attr(h, "message")) === message).map((h) => attr(h, "part"));
    const chosen = parts(message).filter((p) => (only ? only.includes(attr(p, "name") ?? "") : !headerParts.includes(attr(p, "name"))));
    let content = chosen.map((p) => samplePart(p, ns, encoded));
    if (style === "rpc") {
      const tag = ns.name({ ns: (body && attr(body, "namespace")) ?? "", name: attr(operation, "name") ?? "" });
      const how = encoded ? ` ${ns.prefix(SOAP[soap].envelope)}:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"` : "";
      content = content.length ? [`<${tag}${how}>`, ...content.flatMap((c) => c.split("\n")).map((l) => `  ${l}`), `</${tag}>`] : [`<${tag}${how}/>`];
    }
    const block = (name: string, inner: string[]) =>
      inner.length
        ? [`  <soapenv:${name}>`, ...inner.flatMap((c) => c.split("\n")).map((l) => `    ${l}`), `  </soapenv:${name}>`]
        : [`  <soapenv:${name}/>`];
    const lines = [...block("Header", headers), ...block("Body", content)];
    return [`<soapenv:Envelope${ns.declarations()}>`, ...lines, "</soapenv:Envelope>"].join("\n");
  };

  const requests: SoapRequest[] = [];
  const offered = new Set<string>();
  let otherPorts = 0;

  const addPort = (service: string, port: string, binding: Element, soap: string, endpoint: string) => {
    const { version } = SOAP[soap];
    const settings = child(binding, soap, "binding")!;
    const portType = lookup(portTypes, binding, attr(binding, "type"));
    if (!portType) warnings.push(`The port type of binding ${attr(binding, "name")} was not found, so its message bodies are empty`);
    const names = new Map<string, number>();

    for (const operation of children(binding, WSDL, "operation")) {
      const name = attr(operation, "name") ?? "operation";
      const inputName = attr(child(operation, WSDL, "input") ?? operation, "name");
      const same = children(portType, WSDL, "operation").filter((o) => attr(o, "name") === name);
      // Overloaded operations share a name and differ by the name of their input.
      const abstract = same.find((o) => same.length > 1 && attr(child(o, WSDL, "input") ?? o, "name") === inputName) ?? same[names.get(name) ?? 0] ?? same[0];
      names.set(name, (names.get(name) ?? 0) + 1);

      const details = child(operation, soap, "operation");
      const action = (details && attr(details, "soapAction")) ?? "";
      const style = (details && attr(details, "style")) ?? attr(settings, "style") ?? "document";
      const id = `${service}/${port}/${name}/${names.get(name)}`;
      const shared = `${attr(binding, "type")}|${name}|${names.get(name)}`;
      requests.push({
        id,
        service,
        port,
        operation: name,
        version,
        endpoint,
        headers:
          version === "1.1"
            ? [["Content-Type", "text/xml; charset=utf-8"], ["SOAPAction", `"${action}"`]]
            : [["Content-Type", `application/soap+xml; charset=utf-8${action ? `; action="${action}"` : ""}`]],
        bodyType: version === "1.1" ? "text/xml" : "application/xml",
        body: envelope(soap, operation, abstract, style),
        documentation: documentation(abstract) ?? documentation(operation),
        duplicate: offered.has(shared),
      });
      offered.add(shared);
    }
  };

  const used = new Set<Element>();
  for (const root of wsdl.definitions) {
    for (const service of children(root, WSDL, "service")) {
      for (const port of children(service, WSDL, "port")) {
        const binding = lookup(bindings, port, attr(port, "binding"));
        const soap = soapNs(binding);
        if (!binding || !soap) {
          otherPorts++;
          continue;
        }
        used.add(binding);
        const address = child(port, soap, "address") ?? children(port).find((c) => c.localName === "address");
        addPort(attr(service, "name") ?? "Service", attr(port, "name") ?? "Port", binding, soap, (address && attr(address, "location")) ?? "");
      }
    }
  }
  // Some WSDLs only describe the interface and leave the address to be filled in.
  if (!requests.length) {
    for (const binding of bindings.values()) {
      const soap = soapNs(binding);
      if (soap && !used.has(binding)) addPort(attr(binding, "name") ?? "Binding", attr(binding, "name") ?? "Binding", binding, soap, "");
    }
  }

  if (!requests.length) throw new Error("No SOAP operations found in this WSDL.");
  if (otherPorts) warnings.push(`Skipped ${otherPorts} port${otherPorts === 1 ? "" : "s"} that ${otherPorts === 1 ? "is" : "are"} not SOAP`);
  if (requests.some((r) => !r.endpoint)) warnings.push("The WSDL gives no endpoint address; the requests use {{SOAP_ENDPOINT}}");
  for (const r of requests) if (!r.endpoint) r.endpoint = "{{SOAP_ENDPOINT}}";
  warnings.push(...schemas.warnings);

  const main = wsdl.definitions[0];
  const name = requests[0].service || attr(main, "name") || "soap-service";
  return { name, requests, warnings: [...new Set(warnings)] };
};
