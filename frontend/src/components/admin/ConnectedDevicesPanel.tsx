import React, { useCallback, useEffect, useState } from "react"
import { toast } from "react-hot-toast"
import { Activity, AlertTriangle, Copy, Plus, RefreshCw, Trash2, Wifi, WifiOff } from "lucide-react"
import { apiFetch } from "../../lib/api"

interface RegisteredDevice {
  id: number
  device_name: string
  device_type: string
  protocol: string
  endpoint_url?: string | null
  poll_interval_sec: number
  api_key_prefix?: string | null
  ward_or_dept?: string | null
  mapped_bed_id?: string | null
  mapped_patient_id?: string | null
  enabled: boolean
  status: string
  last_seen_at?: string | null
  last_error?: string | null
}

interface DeviceReading {
  id: number
  device_id: number
  device_name?: string
  device_type?: string
  mapped_bed_id?: string
  reading_type: string
  patient_id?: string | null
  fetched_at?: string
  normalized: Record<string, any>
  alerts: Array<{ code: string; severity: string; message: string }>
}

interface DeadLetterItem {
  id: number
  device_id?: number | null
  protocol?: string
  error_reason: string
  raw_payload?: string
  created_at?: string
}

export default function ConnectedDevicesPanel() {
  const [devices, setDevices] = useState<RegisteredDevice[]>([])
  const [readings, setReadings] = useState<DeviceReading[]>([])
  const [deadLetters, setDeadLetters] = useState<DeadLetterItem[]>([])
  const [loading, setLoading] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [newToken, setNewToken] = useState<string | null>(null)

  const [form, setForm] = useState({
    device_name: "",
    device_type: "vitals_monitor",
    protocol: "hl7_v2",
    endpoint_url: "",
    poll_interval_sec: 30,
    ward_or_dept: "ICU",
    mapped_bed_id: "",
    mapped_patient_id: "",
  })

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [dRes, rRes, dlRes] = await Promise.all([
        apiFetch("/api/devices").then((r) => r.json()),
        apiFetch("/api/devices/readings?limit=25").then((r) => r.json()),
        apiFetch("/api/devices/dead-letter?limit=20").then((r) => r.json()),
      ])
      setDevices(Array.isArray(dRes.devices) ? dRes.devices : [])
      setReadings(Array.isArray(rRes.readings) ? rRes.readings : [])
      setDeadLetters(Array.isArray(dlRes.dead_letters) ? dlRes.dead_letters : [])
    } catch (err: any) {
      toast.error(err?.message || "Failed to load connected devices")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
    const timer = window.setInterval(() => void loadAll(), 15000)
    return () => window.clearInterval(timer)
  }, [loadAll])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.device_name.trim()) {
      toast.error("Device name is required")
      return
    }
    try {
      const res = await apiFetch("/api/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed to register device")
      setNewToken(data.device_token || null)
      toast.success(`Registered ${data.device?.device_name}`)
      setShowAdd(false)
      setForm({
        device_name: "",
        device_type: "vitals_monitor",
        protocol: "hl7_v2",
        endpoint_url: "",
        poll_interval_sec: 30,
        ward_or_dept: "ICU",
        mapped_bed_id: "",
        mapped_patient_id: "",
      })
      void loadAll()
    } catch (err: any) {
      toast.error(err?.message || "Failed to register device")
    }
  }

  const handleToggle = async (dev: RegisteredDevice) => {
    try {
      await apiFetch(`/api/devices/${dev.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !dev.enabled }),
      })
      toast.success(`${dev.device_name} ${dev.enabled ? "disabled" : "enabled"}`)
      void loadAll()
    } catch (err: any) {
      toast.error(err?.message || "Failed to update device")
    }
  }

  const handlePullNow = async (dev: RegisteredDevice) => {
    try {
      const res = await apiFetch(`/api/devices/${dev.id}/pull-now`, { method: "POST" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Pull failed")
      toast.success(`Pulled ${data.polled ?? 0} reading(s), ${data.ingested ?? 0} new`)
      void loadAll()
    } catch (err: any) {
      toast.error(err?.message || "Pull failed")
    }
  }

  const handleDelete = async (dev: RegisteredDevice) => {
    if (!window.confirm(`Remove device "${dev.device_name}"?`)) return
    try {
      await apiFetch(`/api/devices/${dev.id}`, { method: "DELETE" })
      toast.success("Device removed")
      void loadAll()
    } catch (err: any) {
      toast.error(err?.message || "Delete failed")
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#DDE2EC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-bold text-[#0F172A] flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#1B4FD8]" />
            Connected Medical &amp; Edge Devices (Auto-Fetch Gateway)
          </h2>
          <p className="text-[12px] text-[#64748B]">
            Register bedside vitals monitors, HL7/ASTM lab analyzers, FHIR endpoints, DICOM modalities, and REST-pull bridges.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-3 py-1.5 text-[12px] font-semibold border border-[#CBD5E1] bg-white hover:bg-gray-50 text-[#334155] flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="px-3 py-1.5 text-[12px] font-semibold bg-[#1B4FD8] hover:bg-[#1740B4] text-white flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Register Device
          </button>
        </div>
      </div>

      {newToken && (
        <div className="bg-amber-50 border border-amber-300 p-3.5 flex items-center justify-between gap-3">
          <div className="text-[12px] text-amber-950">
            <strong>One-Time Device Token (`X-Device-Token`):</strong>{" "}
            <code className="bg-white px-2 py-0.5 border border-amber-200 font-mono">{newToken}</code>
            <span className="ml-2 text-amber-800">Copy this now — it will not be shown again.</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(newToken)
                toast.success("Device token copied")
              }}
              className="px-2.5 py-1 text-[11.5px] font-semibold bg-white border border-amber-300 text-amber-900 flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy
            </button>
            <button
              type="button"
              onClick={() => setNewToken(null)}
              className="px-2 py-1 text-[11.5px] text-amber-800 hover:underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showAdd && (
        <form onSubmit={handleCreate} className="bg-white border border-[#DDE2EC] p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Device Name *</label>
            <input
              value={form.device_name}
              onChange={(e) => setForm({ ...form, device_name: e.target.value })}
              placeholder="e.g. ICU-Bed-01 Philips MX800"
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
              required
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Device Type</label>
            <select
              value={form.device_type}
              onChange={(e) => setForm({ ...form, device_type: e.target.value })}
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px] bg-white"
            >
              <option value="vitals_monitor">Vitals Monitor</option>
              <option value="lab_analyzer">Lab Analyzer</option>
              <option value="dicom_modality">DICOM Modality</option>
              <option value="barcode_scanner">Barcode / RFID Scanner</option>
              <option value="kiosk">Check-In Kiosk</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Protocol</label>
            <select
              value={form.protocol}
              onChange={(e) => setForm({ ...form, protocol: e.target.value })}
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px] bg-white"
            >
              <option value="hl7_v2">HL7 v2 Push (`/api/devices/ingest/hl7`)</option>
              <option value="fhir">FHIR R4 Push (`/api/devices/ingest/fhir`)</option>
              <option value="rest_pull">REST Auto-Pull (Scheduled Poller)</option>
              <option value="dicom_notify">DICOM Notify (`/api/devices/ingest/dicom-notify`)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Ward / Dept</label>
            <input
              value={form.ward_or_dept}
              onChange={(e) => setForm({ ...form, ward_or_dept: e.target.value })}
              placeholder="ICU / ER / Lab"
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Mapped Bed ID</label>
            <input
              value={form.mapped_bed_id}
              onChange={(e) => setForm({ ...form, mapped_bed_id: e.target.value })}
              placeholder="e.g. ICU-01"
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Mapped Patient ID (optional)</label>
            <input
              value={form.mapped_patient_id}
              onChange={(e) => setForm({ ...form, mapped_patient_id: e.target.value })}
              placeholder="e.g. PAT-100001"
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Pull Endpoint URL (for REST Auto-Pull)</label>
            <input
              value={form.endpoint_url}
              onChange={(e) => setForm({ ...form, endpoint_url: e.target.value })}
              placeholder="http://192.168.1.50:9000/vitals"
              className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
            />
          </div>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-[11px] font-semibold text-[#475569] mb-1">Poll Interval (s)</label>
              <input
                type="number"
                min={5}
                max={86400}
                value={form.poll_interval_sec}
                onChange={(e) => setForm({ ...form, poll_interval_sec: Number(e.target.value) || 30 })}
                className="w-full border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-1.5 text-[12.5px] font-semibold bg-[#1B4FD8] hover:bg-[#1740B4] text-white cursor-pointer"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Registered Devices Table */}
      <div className="bg-white border border-[#DDE2EC] overflow-x-auto">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-[#F1F5F9] border-b border-[#DDE2EC] text-[11px] text-[#475569] uppercase font-mono">
              <th className="px-3 py-2.5">Device</th>
              <th className="px-3 py-2.5">Type / Protocol</th>
              <th className="px-3 py-2.5">Ward / Bed / Patient</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Token Prefix</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2F6]">
            {devices.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[#64748B]">
                  No devices registered yet. Click <strong>Register Device</strong> to connect a monitor, analyzer, or modality.
                </td>
              </tr>
            ) : (
              devices.map((d) => (
                <tr key={d.id} className="hover:bg-[#F8FAFC]">
                  <td className="px-3 py-2.5 font-semibold text-[#0F172A]">
                    {d.device_name}
                    {d.last_error && (
                      <div className="text-[11px] text-rose-600 font-normal truncate max-w-xs">{d.last_error}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 mr-1">{d.device_type}</span>
                    <span className="font-mono text-[11px] bg-blue-50 text-blue-700 px-1.5 py-0.5">{d.protocol}</span>
                  </td>
                  <td className="px-3 py-2.5 text-[#475569]">
                    {[d.ward_or_dept, d.mapped_bed_id && `Bed ${d.mapped_bed_id}`, d.mapped_patient_id]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold ${
                        !d.enabled
                          ? "bg-gray-100 text-gray-600"
                          : d.status === "degraded"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {d.enabled ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                      {d.enabled ? d.status : "disabled"}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#64748B]">{d.api_key_prefix || "—"}…</td>
                  <td className="px-3 py-2.5 text-right space-x-2">
                    {d.protocol === "rest_pull" && d.endpoint_url && (
                      <button
                        type="button"
                        onClick={() => void handlePullNow(d)}
                        className="px-2 py-1 text-[11px] font-semibold border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer"
                      >
                        Pull Now
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggle(d)}
                      className="px-2 py-1 text-[11px] font-semibold border border-[#CBD5E1] bg-white hover:bg-gray-50 cursor-pointer"
                    >
                      {d.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(d)}
                      className="p-1 text-rose-600 hover:bg-rose-50 inline-flex items-center cursor-pointer"
                      title="Delete device"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Live Readings & Dead Letters */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#DDE2EC] p-3.5">
          <h3 className="text-[13px] font-bold text-[#0F172A] mb-2">Recent Auto-Fetched Readings ({readings.length})</h3>
          <div className="space-y-2 max-h-64 overflow-y-auto text-[12px]">
            {readings.length === 0 ? (
              <div className="text-[#64748B] py-4 text-center">No device readings ingested yet.</div>
            ) : (
              readings.map((r) => (
                <div key={r.id} className="border border-[#E2E8F0] p-2.5 bg-[#F8FAFC]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0F172A]">
                      {r.device_name || `Device #${r.device_id}`} · {r.reading_type}
                    </span>
                    <span className="font-mono text-[11px] text-[#64748B]">
                      {r.patient_id || "Unmapped"}
                    </span>
                  </div>
                  <div className="text-[11.5px] text-[#334155] mt-1 font-mono">
                    {[
                      r.normalized.bp && `BP ${r.normalized.bp}`,
                      r.normalized.pulse != null && `HR ${r.normalized.pulse}`,
                      r.normalized.spo2 != null && `SpO2 ${r.normalized.spo2}%`,
                      r.normalized.temperature != null && `Temp ${r.normalized.temperature}`,
                      r.normalized.respiratory_rate != null && `RR ${r.normalized.respiratory_rate}`,
                    ]
                      .filter(Boolean)
                      .join(" · ") || JSON.stringify(r.normalized)}
                  </div>
                  {r.alerts && r.alerts.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {r.alerts.map((a, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] font-bold bg-rose-100 text-rose-800">
                          <AlertTriangle className="w-3 h-3" /> {a.message}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white border border-[#DDE2EC] p-3.5">
          <h3 className="text-[13px] font-bold text-[#0F172A] mb-2">Quarantined / Dead-Letter Payloads ({deadLetters.length})</h3>
          <div className="space-y-2 max-h-64 overflow-y-auto text-[12px]">
            {deadLetters.length === 0 ? (
              <div className="text-[#64748B] py-4 text-center">No malformed or failed payloads.</div>
            ) : (
              deadLetters.map((dl) => (
                <div key={dl.id} className="border border-rose-200 bg-rose-50/50 p-2.5">
                  <div className="font-semibold text-rose-900">
                    [{dl.protocol || "unknown"}] {dl.error_reason}
                  </div>
                  {dl.raw_payload && (
                    <div className="font-mono text-[11px] text-rose-700 truncate mt-1">{dl.raw_payload}</div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
