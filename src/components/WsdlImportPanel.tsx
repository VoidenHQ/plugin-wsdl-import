import React, { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { writeRequests } from "../lib/files";
import { loadWsdl } from "../lib/loader";
import { readLocation } from "../lib/read";
import { buildSoapApi, type SoapApi, type SoapRequest } from "../lib/wsdl";

export type WsdlSource = { location: string; text?: string };
type Props = { source?: WsdlSource; getProject: () => Promise<string | null | undefined>; onClose: () => void };

const button = "px-3 py-1 rounded-sm text-sm border border-border text-text disabled:opacity-50 disabled:cursor-not-allowed";

export const WsdlImportPanel: React.FC<Props> = ({ source, getProject, onClose }) => {
  const [location, setLocation] = useState(source?.location ?? "");
  const [api, setApi] = useState<SoapApi | null>(null);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const load = useCallback(async ({ location, text }: WsdlSource) => {
    const at = location.trim();
    if (!at) return;
    setBusy("Reading WSDL…");
    setError("");
    setDone("");
    setApi(null);
    try {
      const next = buildSoapApi(await loadWsdl(at, readLocation, text));
      setApi(next);
      setChosen(Object.fromEntries(next.requests.map((r) => [r.id, !r.duplicate])));
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy("");
    }
  }, []);

  useEffect(() => {
    if (source) load(source);
  }, [source, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ports = useMemo(() => {
    const map = new Map<string, SoapRequest[]>();
    for (const r of api?.requests ?? []) map.set(`${r.service}/${r.port}`, [...(map.get(`${r.service}/${r.port}`) ?? []), r]);
    return [...map.values()];
  }, [api]);
  const picked = api?.requests.filter((r) => chosen[r.id]) ?? [];

  const chooseFile = async () => {
    const [file] = (await (window as any).electron.dialog.openFile({ properties: ["openFile"], filters: [{ name: "WSDL", extensions: ["wsdl", "xml"] }] })) ?? [];
    if (!file) return;
    setLocation(file);
    await load({ location: file });
  };

  const create = async () => {
    setError("");
    setDone("");
    try {
      const project = await getProject();
      if (!project) throw new Error("Open a project first.");
      const label = (n: number) => `Creating ${n}/${picked.length}…`;
      setBusy(label(0));
      const folder = await writeRequests((window as any).electron.files, project, api!.name, picked, (n) => setBusy(label(n)));
      setDone(`Created ${picked.length} request${picked.length === 1 ? "" : "s"} in ${folder}`);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy("");
    }
  };

  const set = (requests: SoapRequest[], on: boolean) => setChosen((c) => ({ ...c, ...Object.fromEntries(requests.map((r) => [r.id, on])) }));

  return (
    <div className="flex flex-col h-full bg-bg text-text" role="dialog" aria-label="Import WSDL" data-testid="wsdl-import">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-panel">
        <span className="text-sm font-medium">Import WSDL</span>
        <button className="flex items-center p-1 gap-2 text-comment border border-border rounded hover:text-text" onClick={onClose}>
          <X size={14} /> (Esc)
        </button>
      </div>

      <form
        className="flex items-center gap-2 p-3 border-b border-border"
        onSubmit={(e) => {
          e.preventDefault();
          load({ location });
        }}
      >
        <input
          className="flex-1 min-w-0 rounded border border-border bg-editor px-2 py-1 text-sm text-text font-mono"
          aria-label="WSDL URL or file"
          placeholder="https://example.com/service?wsdl"
          autoFocus={!source}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
        />
        <button type="submit" className={`${button} bg-active`} disabled={!!busy || !location.trim()}>Load</button>
        <button type="button" className={`${button} bg-active`} disabled={!!busy} onClick={chooseFile}>Choose file…</button>
      </form>

      <div className="flex-1 overflow-auto p-3 space-y-3" style={{ minHeight: 0 }}>
        {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
        {!api && !error && !busy && <p className="text-sm text-comment">Enter the address of a WSDL or choose a file. Each operation becomes a ready-to-send SOAP request.</p>}
        {api && api.warnings.length > 0 && (
          <ul className="text-xs text-comment">
            {api.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}
        {ports.map((requests) => {
          const { service, port, version, endpoint } = requests[0];
          return (
            <div key={`${service}/${port}`} className="space-y-1">
              <label className="flex items-center gap-2 px-3 py-2 bg-active rounded text-sm font-medium">
                <input type="checkbox" checked={requests.every((r) => chosen[r.id])} onChange={(e) => set(requests, e.target.checked)} />
                {service === port ? port : `${service} / ${port}`}
                <span className="text-xs text-comment">SOAP {version}</span>
              </label>
              <p className="px-3 text-xs text-comment font-mono break-all">{endpoint}</p>
              {requests.map((r) => (
                <label key={r.id} className="flex items-start gap-2 px-3 py-1 text-xs">
                  <input type="checkbox" checked={!!chosen[r.id]} onChange={(e) => set([r], e.target.checked)} />
                  <span className="min-w-0">
                    <span className="font-mono font-bold break-all">{r.operation}</span>
                    {r.documentation && <span className="text-comment ml-2">{r.documentation}</span>}
                  </span>
                </label>
              ))}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 px-3 py-2 border-t border-border">
        <span className="text-sm text-comment" role="status">{busy || done}</span>
        <button className={`${button} bg-button-primary`} disabled={!!busy || !picked.length} onClick={create}>
          {picked.length ? `Create ${picked.length} request${picked.length === 1 ? "" : "s"}` : "Create requests"}
        </button>
      </div>
    </div>
  );
};
