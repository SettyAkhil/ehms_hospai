import assert from "node:assert/strict"
import { recordSpecimenOnServer } from "../src/services/labOrdersDb"
import { verifyPrescriptionOnServer, dispensePrescriptionOnServer } from "../src/services/pharmacyOrdersApi"

const store = new Map<string, string>()
;(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  addEventListener: () => {},
  removeEventListener: () => {},
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

let visitPaid = false

;(globalThis as any).fetch = async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : undefined

  if (url.endsWith("/specimen")) {
    if (!visitPaid) {
      return new Response(
        JSON.stringify({ error: "payment_pending", message: "Order payment is pending; collect payment before specimen collection" }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      )
    }
    return new Response(JSON.stringify({ status: "ok", specimen_id: body.specimen_id }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  }

  if (url.endsWith("/verify")) {
    return new Response(
      JSON.stringify({ status: "verified", invoice_id: 9, invoice_no: "INV-OP-00009" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/fulfill")) {
    if (!body?.patient_check) {
      return new Response(JSON.stringify({ error: "patient_verification_required", message: "Scan UHID" }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      })
    }
    if (body.patient_check !== "UMR-1001") {
      return new Response(JSON.stringify({ error: "patient_mismatch", message: "UHID mismatch" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      })
    }
    if (!visitPaid) {
      return new Response(JSON.stringify({ error: "payment_pending", message: "Pharmacy payment is pending" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      })
    }
    return new Response(
      JSON.stringify({ status: "ok", dispensed_batches: body.medicines }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
}

async function run() {
  // 1. Verify prescription attaches charge to visit's single invoice
  const verified = await verifyPrescriptionOnServer(77, [{ name: "Amoxicillin", quantity: 10, unit_price: 12 }])
  assert.equal(verified.ok, true)
  assert.equal(verified.invoiceNo, "INV-OP-00009")
  console.log("PASS  pharmacy verification attaches charge to unified visit invoice")

  // 2. Payment gate blocks both lab specimen and pharmacy dispense while unpaid
  const specBlocked = await recordSpecimenOnServer(501, 101, "SPEC-101", "Blood")
  assert.equal(specBlocked.ok, false)
  assert.match(specBlocked.error || "", /payment is pending/i)

  const rxBlocked = await dispensePrescriptionOnServer(77, {
    patientCheck: "UMR-1001",
    medicines: [{ name: "Amoxicillin", quantity: 10, unit_price: 12, batch_no: "B2", expiry_date: "2028-12-31" }],
  })
  assert.equal(rxBlocked.ok, false)
  assert.match(rxBlocked.error || "", /payment is pending/i)
  console.log("PASS  payment gate blocks lab specimen and pharmacy dispense when unpaid")

  // 3. UHID mismatch blocks dispense even after payment
  visitPaid = true
  const wrongUhid = await dispensePrescriptionOnServer(77, {
    patientCheck: "UMR-9999",
    medicines: [{ name: "Amoxicillin", quantity: 10, unit_price: 12, batch_no: "B2", expiry_date: "2028-12-31" }],
  })
  assert.equal(wrongUhid.ok, false)
  assert.match(wrongUhid.error || "", /mismatch/i)
  console.log("PASS  UHID/barcode mismatch blocks pharmacy dispense")

  // 4. Paid + matching UHID allows both specimen collection and pharmacy dispense
  const specOk = await recordSpecimenOnServer(501, 101, "SPEC-101", "Blood")
  assert.equal(specOk.ok, true)
  const rxOk = await dispensePrescriptionOnServer(77, {
    patientCheck: "UMR-1001",
    medicines: [{ name: "Amoxicillin", quantity: 10, unit_price: 12, batch_no: "B2", expiry_date: "2028-12-31" }],
  })
  assert.equal(rxOk.ok, true)
  console.log("PASS  specimen collection and pharmacy dispense succeed after payment and UHID check")
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
