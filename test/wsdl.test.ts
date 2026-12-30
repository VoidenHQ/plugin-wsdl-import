import { describe, expect, it, beforeEach } from "vitest";
import { fileName, toVoidFile, writeRequests } from "../src/lib/files";
import { loadWsdl, resolveLocation } from "../src/lib/loader";
import { decodeXml, readLocation } from "../src/lib/read";
import { buildSoapApi } from "../src/lib/wsdl";
import { parseXml } from "../src/lib/xml";

const XS = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
const SOAP11 = "http://schemas.xmlsoap.org/wsdl/soap/";
const SOAP12 = "http://schemas.xmlsoap.org/wsdl/soap12/";

/** A one-operation document-style WSDL around the given schemas. */
const wsdl = (schemas: string, o: { soap?: string; input?: string; message?: string; style?: string; body?: string; service?: string; extra?: string } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<w:definitions name="Shop" targetNamespace="urn:shop" xmlns:w="http://schemas.xmlsoap.org/wsdl/" xmlns:s="${o.soap ?? SOAP11}" xmlns:t="urn:shop" xmlns:d="urn:data" ${XS}>
  <w:types>${schemas}</w:types>
  <w:message name="In">${o.message ?? '<w:part name="body" element="d:Order"/>'}</w:message>
  <w:portType name="PT"><w:operation name="PlaceOrder"><w:documentation>Places
    an *order*.</w:documentation><w:input message="t:In"/></w:operation></w:portType>
  <w:binding name="B" type="t:PT"><s:binding style="${o.style ?? "document"}" transport="http"/>
    <w:operation name="PlaceOrder"><s:operation soapAction="urn:place"/><w:input>${o.input ?? `<s:body use="literal" ${o.body ?? ""}/>`}</w:input></w:operation></w:binding>
  ${o.service ?? '<w:service name="ShopService"><w:port name="ShopPort" binding="t:B"><s:address location="https://shop.test/soap"/></w:port></w:service>'}
  ${o.extra ?? ""}
</w:definitions>`;
const schema = (inner: string, attrs = 'targetNamespace="urn:data" elementFormDefault="qualified" xmlns="urn:data"') => `<xs:schema ${XS} ${attrs}>${inner}</xs:schema>`;

const read = (files: Record<string, string>) => async (at: string) => {
  if (!(at in files)) throw new Error("file not found");
  return files[at];
};
const api = async (text: string, files: Record<string, string> = {}, at = "/p/shop.wsdl") => buildSoapApi(await loadWsdl(at, read(files), text));
/** The generated envelope, also proving that it is well-formed and that every prefix is declared. */
const body = async (text: string, files?: Record<string, string>, at?: string) => {
  const result = await api(text, files, at);
  parseXml(result.requests[0].body, "body");
  return result.requests[0].body;
};

describe("requests", () => {
  const order = schema('<xs:element name="Order"><xs:complexType><xs:sequence><xs:element name="id" type="xs:int"/></xs:sequence></xs:complexType></xs:element>');

  it("fills in endpoint, SOAPAction, content type and body for SOAP 1.1", async () => {
    const [r] = (await api(wsdl(order))).requests;
    expect(r).toMatchObject({ operation: "PlaceOrder", version: "1.1", endpoint: "https://shop.test/soap", bodyType: "text/xml", documentation: "Places an *order*." });
    expect(r.headers).toEqual([["Content-Type", "text/xml; charset=utf-8"], ["SOAPAction", '"urn:place"']]);
    expect(r.body).toBe(
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns1="urn:data">\n  <soapenv:Header/>\n  <soapenv:Body>\n    <ns1:Order>\n      <ns1:id>0</ns1:id>\n    </ns1:Order>\n  </soapenv:Body>\n</soapenv:Envelope>',
    );
  });

  it("puts the action in the content type for SOAP 1.2", async () => {
    const [r] = (await api(wsdl(order, { soap: SOAP12 }))).requests;
    expect(r.headers).toEqual([["Content-Type", 'application/soap+xml; charset=utf-8; action="urn:place"']]);
    expect(r.body).toContain('xmlns:soapenv="http://www.w3.org/2003/05/soap-envelope"');
  });

  it("marks the SOAP 1.2 copy of an operation as a duplicate and skips HTTP ports", async () => {
    const extra = `<w:binding name="B12" type="t:PT"><b:binding xmlns:b="${SOAP12}"/><w:operation name="PlaceOrder"/></w:binding><w:binding name="H" type="t:PT"/>
      <w:service name="More"><w:port name="P12" binding="t:B12"/><w:port name="PH" binding="t:H"/></w:service>`;
    const { requests, warnings } = await api(wsdl(order, { extra }));
    expect(requests.map((r) => [r.version, r.duplicate])).toEqual([["1.1", false], ["1.2", true]]);
    expect(warnings).toContain("Skipped 1 port that is not SOAP");
  });

  it("uses a variable when the WSDL has no service", async () => {
    const { requests } = await api(wsdl(order, { service: "" }));
    expect(requests[0].endpoint).toBe("{{SOAP_ENDPOINT}}");
  });

  it("wraps RPC parameters in the operation, unqualified", async () => {
    const text = await body(wsdl("", { style: "rpc", body: 'namespace="urn:rpc"', message: '<w:part name="qty" type="xs:int"/><w:part name="note" type="xs:string"/>' }));
    expect(text).toContain("<ns1:PlaceOrder>\n      <qty>0</qty>\n      <note>string</note>\n    </ns1:PlaceOrder>");
    expect(text).toContain('xmlns:ns1="urn:rpc"');
  });

  it("adds xsi:type and encodingStyle for RPC/encoded", async () => {
    const text = await body(wsdl("", { style: "rpc", input: '<s:body use="encoded" namespace="urn:rpc"/>', message: '<w:part name="qty" type="xs:int"/>' }));
    expect(text).toContain('<qty xsi:type="xsd:int">0</qty>');
    expect(text).toContain("soapenv:encodingStyle=");
  });

  it("puts SOAP headers in the header, not in the body", async () => {
    const two = schema('<xs:element name="Order" type="xs:string"/><xs:element name="Auth" type="xs:string"/>');
    const text = await body(wsdl(two, { message: '<w:part name="body" element="d:Order"/><w:part name="auth" element="d:Auth"/>', input: '<s:header message="t:In" part="auth" use="literal"/><s:body use="literal"/>' }));
    expect(text).toMatch(/<soapenv:Header>\s*<ns1:Auth>string<\/ns1:Auth>\s*<\/soapenv:Header>\s*<soapenv:Body>\s*<ns\d:Order>string<\/ns\d:Order>\s*<\/soapenv:Body>/);
  });

  it("explains files it can't use", async () => {
    await expect(api('<description xmlns="http://www.w3.org/ns/wsdl"/>')).rejects.toThrow("WSDL 2.0");
    await expect(api("<html/>")).rejects.toThrow("not a WSDL");
    await expect(api("<a><b></a>")).rejects.toThrow("not valid XML");
    await expect(api(wsdl(order).replaceAll(SOAP11, "urn:other"))).rejects.toThrow("No SOAP operations");
  });
});

describe("sample bodies", () => {
  const of = (inner: string, attrs?: string) => body(wsdl(schema(inner, attrs)));

  it("covers inheritance, enums, defaults, limits, attributes and simple content", async () => {
    const text = await of(`
      <xs:complexType name="Base"><xs:sequence><xs:element name="first" type="xs:string"/></xs:sequence><xs:attribute name="v" type="xs:string" use="required" fixed="2"/></xs:complexType>
      <xs:simpleType name="Color"><xs:restriction base="xs:string"><xs:enumeration value="red &amp; blue"/><xs:enumeration value="b"/></xs:restriction></xs:simpleType>
      <xs:complexType name="Price"><xs:simpleContent><xs:extension base="xs:decimal"><xs:attribute name="currency" type="Color" use="required"/><xs:attribute name="opt" type="xs:string"/></xs:extension></xs:simpleContent></xs:complexType>
      <xs:element name="Order"><xs:complexType><xs:complexContent><xs:extension base="Base"><xs:sequence>
        <xs:element name="color" type="Color"/><xs:element name="price" type="Price" minOccurs="0"/><xs:element name="when" type="xs:date" default="2030-02-02"/>
        <xs:element name="code"><xs:simpleType><xs:restriction base="xs:string"><xs:length value="3"/></xs:restriction></xs:simpleType></xs:element>
        <xs:element name="age"><xs:simpleType><xs:restriction base="xs:int"><xs:minInclusive value="18"/></xs:restriction></xs:simpleType></xs:element>
      </xs:sequence></xs:extension></xs:complexContent></xs:complexType></xs:element>`);
    expect(text).toContain('<ns1:Order v="2">\n      <ns1:first>string</ns1:first>\n      <ns1:color>red &amp; blue</ns1:color>\n      <!-- Optional -->\n      <ns1:price currency="red &amp; blue">0</ns1:price>');
    for (const part of ["<ns1:when>2030-02-02<", "<ns1:code>str<", "<ns1:age>18<"]) expect(text).toContain(part);
  });

  it("keeps local elements unqualified unless the schema or the element says otherwise", async () => {
    const text = await of('<xs:element name="Order"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/><xs:element name="b" type="xs:int" form="qualified"/></xs:sequence></xs:complexType></xs:element>', 'targetNamespace="urn:data"');
    expect(text).toContain("<a>0</a>");
    expect(text).toContain("<ns1:b>0</ns1:b>");
  });

  it("stops at recursive types, also through a choice", async () => {
    const text = await of(`<xs:complexType name="Node"><xs:sequence><xs:element name="name" type="xs:string"/><xs:element name="child" type="Node" minOccurs="0" maxOccurs="unbounded"/>
      <xs:choice><xs:element name="nested" type="Node"/><xs:element name="leaf" type="xs:int"/></xs:choice></xs:sequence></xs:complexType><xs:element name="Order" type="Node"/>`);
    expect(text).toContain("<!-- Choose one of: nested, leaf -->\n      <ns1:leaf>0</ns1:leaf>");
    expect(text).not.toContain("ns1:child");
  });

  it("replaces abstract types and elements with concrete ones", async () => {
    const text = await of(`<xs:complexType name="Pay" abstract="true"/><xs:complexType name="Card"><xs:complexContent><xs:extension base="Pay"><xs:sequence><xs:element name="no" type="xs:string"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>
      <xs:element name="Any" abstract="true" type="xs:string"/><xs:element name="Real" substitutionGroup="Any"/>
      <xs:element name="Order"><xs:complexType><xs:sequence><xs:element name="pay" type="Pay"/><xs:element ref="Any"/></xs:sequence></xs:complexType></xs:element>`);
    expect(text).toContain('<ns1:pay xsi:type="ns1:Card">');
    expect(text).toContain("<ns1:Real>string</ns1:Real>");
  });

  it("follows groups and attribute groups", async () => {
    const text = await of(`<xs:group name="G"><xs:sequence><xs:element name="g" type="xs:boolean"/></xs:sequence></xs:group><xs:attributeGroup name="A"><xs:attribute name="a" type="xs:int" use="required"/></xs:attributeGroup>
      <xs:element name="Order"><xs:complexType><xs:sequence><xs:group ref="G"/></xs:sequence><xs:attributeGroup ref="A"/></xs:complexType></xs:element>`);
    expect(text).toContain('<ns1:Order a="0">\n      <ns1:g>false</ns1:g>');
  });

  it("stays small when types multiply", async () => {
    const levels = Array.from({ length: 12 }, (_, i) => `<xs:complexType name="L${i}"><xs:sequence>${[1, 2, 3, 4].map((n) => `<xs:element name="e${n}" minOccurs="0" type="${i < 11 ? `L${i + 1}` : "xs:int"}"/>`).join("")}</xs:sequence></xs:complexType>`).join("");
    const text = await of(`${levels}<xs:element name="Order" type="L0"/>`);
    expect(text.split("\n").length).toBeLessThan(6000);
  });

  it("says what is missing instead of failing", async () => {
    const { requests, warnings } = await api(wsdl(schema('<xs:element name="Order" type="Gone"/>')));
    expect(requests[0].body).toContain("type Gone not found");
    expect(warnings).toEqual(["type Gone is not defined in the WSDL or its schemas"]);
  });
});

describe("linked files", () => {
  const main = `<xs:schema ${XS}><xs:import namespace="urn:data" schemaLocation="../xsd/data.xsd"/></xs:schema>`;
  const data = schema('<xs:include schemaLocation="types.xsd"/><xs:import namespace="urn:other" schemaLocation="other.xsd"/><xs:element name="Order" type="Shared"/>');
  // No target namespace of its own: it takes that of the file including it. It also includes back.
  const types = schema('<xs:include schemaLocation="data.xsd"/><xs:complexType name="Shared"><xs:sequence><xs:element name="i" type="Id"/><xs:element ref="o:Thing" xmlns:o="urn:other"/></xs:sequence></xs:complexType><xs:simpleType name="Id"><xs:restriction base="xs:int"/></xs:simpleType>', 'elementFormDefault="qualified"');
  const other = schema('<xs:element name="Thing" type="xs:string"/>', 'targetNamespace="urn:other"');

  it("reads nested schemas from disk and from the web", async () => {
    for (const base of ["/p/", "https://host.test/p/"]) {
      const files = { [`${base}xsd/data.xsd`]: data, [`${base}xsd/types.xsd`]: types, [`${base}xsd/other.xsd`]: other };
      const text = await body(wsdl(main), files, `${base}wsdl/shop.wsdl?wsdl`.replace(/^(\/.*)\?wsdl$/, "$1"));
      expect(text).toMatch(/<ns1:i>0<\/ns1:i>\s*<ns2:Thing>string<\/ns2:Thing>/);
    }
  });

  it("follows wsdl:import", async () => {
    const whole = wsdl(schema('<xs:element name="Order" type="xs:int"/>'), { service: "" });
    const top = `<definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:s="${SOAP11}" xmlns:x="urn:shop" targetNamespace="urn:top"><import namespace="urn:shop" location="part.wsdl"/><service name="S"><port name="P" binding="x:B"><s:address location="http://a.test"/></port></service></definitions>`;
    const { requests } = await api(top, { "/p/part.wsdl": whole });
    expect(requests[0]).toMatchObject({ service: "S", endpoint: "http://a.test" });
    expect(requests[0].body).toContain("<ns1:Order>0</ns1:Order>");
  });

  it("carries on with a warning when a file is missing", async () => {
    const { warnings } = await api(wsdl(main));
    expect(warnings[0]).toBe("Could not read ../xsd/data.xsd: file not found");
  });

  it("resolves locations, and never lets a web document name a local file", () => {
    expect(resolveLocation("https://h.test/a/b?wsdl", "b?xsd=1")).toBe("https://h.test/a/b?xsd=1");
    expect(resolveLocation("/a/b/c.wsdl", "./d/../e.xsd")).toBe("/a/b/e.xsd");
    expect(resolveLocation("C:\\w\\c.wsdl", "x\\e.xsd")).toBe("C:/w/x/e.xsd");
    expect(resolveLocation("/a/c.wsdl", "https://h.test/e.xsd")).toBe("https://h.test/e.xsd");
    expect(resolveLocation("https://h.test/a", "file:///etc/passwd")).toBeUndefined();
  });

  it("reads URLs through the app and reports failures", async () => {
    let response: any = { status: 200, statusText: "OK", body: new TextEncoder().encode("<a/>") };
    (window as any).electron = { request: { sendSecure: async () => response } };
    expect(await readLocation("https://h.test/a")).toBe("<a/>");
    response = { status: 404, statusText: "Not Found", body: new Uint8Array(1) };
    await expect(readLocation("https://h.test/a")).rejects.toThrow("the server answered 404 Not Found");
    response = { ok: false, status: 0, error: "self-signed certificate" };
    await expect(readLocation("https://h.test/a")).rejects.toThrow("self-signed certificate");
  });

  it("decodes by the declared encoding", () => {
    const bytes = Uint8Array.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>\u00e9</a>', (c) => c.charCodeAt(0));
    expect(decodeXml(bytes)).toContain("<a>é</a>");
  });
});

describe("files", () => {
  const written = new Map<string, string>();
  const files = {
    createDirectory: async (parent: string, name: string) => ([...written.keys()].some((k) => k.startsWith(`${parent}/${name}/`)) ? `${name}-1` : name),
    write: async (path: string, content: string) => void written.set(path, content),
  };
  beforeEach(() => {
    written.clear();
    (window as any).__voidenHelpers__ = {
      "voiden-rest-api": { createHeadersTableNode: (rows: any) => ({ type: "headers-table", rows }), createXMLBodyNode: (text: string, contentType: string) => ({ type: "xml_body", text, contentType }), convertBlocksToVoidFile: (title: string, blocks: any[]) => JSON.stringify({ title, blocks }) },
    };
  });
  const request = { id: "", service: "S", port: "P", operation: "Get", version: "1.1" as const, endpoint: "http://a", headers: [], bodyType: "text/xml" as const, body: "<a/>", duplicate: false };

  it("writes one file per operation and never reuses a name or a folder", async () => {
    const list = [request, { ...request, operation: "get" }, { ...request, operation: "a/b: c" }];
    expect(await writeRequests(files, "/p", "S", list)).toBe("S");
    expect(await writeRequests(files, "/p", "S", [request])).toBe("S-1");
    expect([...written.keys()]).toEqual(["/p/S/Get.void", "/p/S/get-2.void", "/p/S/a-b-c.void", "/p/S-1/Get.void"]);
  });

  it("separates ports into folders", async () => {
    await writeRequests(files, "/p", "S", [request, { ...request, port: "P12" }]);
    expect([...written.keys()]).toEqual(["/p/S/P/Get.void", "/p/S/P12/Get.void"]);
  });

  it("writes documentation as literal text", () => {
    expect(JSON.parse(toVoidFile({ ...request, documentation: "Use *id*" })).blocks[0]).toEqual({ type: "paragraph", text: "Use \\*id\\*" });
  });

  it("makes safe names", () => {
    expect([fileName("../x"), fileName("con"), fileName("  "), fileName("Größe")]).toEqual(["x", "con-", "unnamed", "Größe"]);
  });
});
