import "./shim"
import { volatileGetItem, volatileSetItem } from "../src/lib/volatileStore"
import { InsuranceEngineService as E, normalizeMessageId } from "../src/services/insuranceDb"
import type { MailRecord, ComprehensiveClaimRecord } from "../src/types/insurance"

const results: string[] = []
const ok = (m: string) => {
  results.push("PASS  " + m)
  console.log("PASS  " + m)
}
const bad = (m: string, e: unknown) => {
  results.push("FAIL  " + m + " -> " + ((e as Error)?.message || e))
  console.error("FAIL  " + m + " -> ", e)
}

async function step(name: string, fn: () => unknown) {
  try {
    await fn()
    ok(name)
  } catch (e) {
    bad(name, e)
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error("Assertion failed: " + msg)
}

;(async () => {
  console.log("Starting Insurance Email Deduplication & Thread Testing...")

  // Test 1: Message-ID Normalization
  await step("normalizeMessageId normalizes brackets, whitespace, and case", () => {
    assert(normalizeMessageId("<test@example.com>") === "<test@example.com>", "bracketed id")
    assert(normalizeMessageId("test@example.com") === "<test@example.com>", "unbracketed id")
    assert(normalizeMessageId("  <abc.123@tpa.org>  ") === "<abc.123@tpa.org>", "whitespace id")
    assert(normalizeMessageId("<<<deep@domain.com>>>") === "<deep@domain.com>", "multiple brackets")
    assert(normalizeMessageId("") === "", "empty string")
    assert(normalizeMessageId(null) === "", "null")
    assert(normalizeMessageId(undefined) === "", "undefined")
  })

  // Test 2: Create a dummy claim to test email operations
  const testClaimId = "CLM-TEST-DEDUP-001"
  const dummyClaim: ComprehensiveClaimRecord = {
    id: testClaimId,
    billingClaimId: "BILL-CLM-001",
    patientId: "UMR-DEDUP-01",
    patientName: "Rohan Verma",
    admissionDate: "2026-11-29",
    status: "PREAUTH_SUBMITTED",
    policy: {
      insurerName: "Star Health",
      policyNumber: "POL-STAR-123",
      memberId: "MEM-123",
      sumInsured: 500000,
      copayPercentage: 10,
      preAuthRequired: true,
    },
    totalHospitalBill: 45000,
    packageBaseAmount: 40000,
    approvedPreAuthAmount: 0,
    consumedBillAmount: 0,
    nonPayableAmount: 0,
    patientShareAmount: 0,
    finalClaimAmount: 0,
    documents: [],
    queries: [],
    auditTrail: [],
    mails: [],
  }

  // Save dummy claim into localStorage via InsuranceEngineService
  const rawCases = JSON.parse(volatileGetItem("hospai_insurance_cases_v2") || "[]")
  const filtered = rawCases.filter((c: any) => c.id !== testClaimId)
  filtered.push(dummyClaim)
  volatileSetItem("hospai_insurance_cases_v2", JSON.stringify(filtered))

  // Test 3: Record initial incoming email
  const msgId1 = "<inbound-sanction-001@starhealth.in>"
  await step("Initial incoming email is recorded successfully", () => {
    const rec = E.recordInsurerEmail(testClaimId, {
      purpose: "Pre-Auth",
      from: "approvals@starhealth.in",
      subject: `[${testClaimId}] Initial Sanction Query`,
      body: "Please provide clinical notes and doctor prescription.",
      receivedAt: "2026-11-29T10:00:00.000Z",
      messageId: msgId1,
      attachments: ["Query_Letter_01.pdf"],
    })

    assert(rec.id === msgId1, "record id should equal normalized messageId")
    assert(rec.messageId === msgId1, "record messageId should be preserved")

    const claim = E.getClaimById(testClaimId)
    assert(claim?.mails?.length === 1, "claim should have exactly 1 email")
    assert(claim?.mails?.[0].id === msgId1, "claim email id matches")
  })

  // Test 4: Repeated sync / duplicate insert with the same Message-ID
  await step("Repeated sync with identical Message-ID does not create a duplicate", () => {
    const rec2 = E.recordInsurerEmail(testClaimId, {
      purpose: "Pre-Auth",
      from: "approvals@starhealth.in",
      subject: `[${testClaimId}] Initial Sanction Query`,
      body: "Please provide clinical notes and doctor prescription.",
      receivedAt: "2026-11-29T10:00:00.000Z",
      messageId: msgId1,
      attachments: ["Query_Letter_01.pdf"],
    })

    const claim = E.getClaimById(testClaimId)
    assert(claim?.mails?.length === 1, "claim should still have exactly 1 email after duplicate insert")
    assert(rec2.id === msgId1, "rec2 returned existing mail record")
  })

  // Test 5: Same Message-ID without brackets does not create a duplicate and merges attachments
  await step("Same Message-ID without brackets is recognized as duplicate and preserves/updates record", () => {
    const unbracketedMid = "inbound-sanction-001@starhealth.in"
    const rec3 = E.recordInsurerEmail(testClaimId, {
      purpose: "Pre-Auth",
      from: "approvals@starhealth.in",
      subject: `[${testClaimId}] Initial Sanction Query`,
      body: "Please provide clinical notes and doctor prescription.",
      receivedAt: "2026-11-29T10:00:00.000Z",
      messageId: unbracketedMid,
      attachments: ["Query_Letter_01.pdf", "Extra_Doc.pdf"],
    })

    const claim = E.getClaimById(testClaimId)
    assert(claim?.mails?.length === 1, "claim should still have exactly 1 email")
    assert(claim?.mails?.[0].attachments.includes("Extra_Doc.pdf"), "attachments merged into existing record")
  })

  // Test 6: Genuine Reply in the thread with different Message-ID IS preserved
  const msgIdReply = "<reply-approval-002@starhealth.in>"
  await step("Genuine reply with different Message-ID is preserved and added as thread item", () => {
    const recReply = E.recordInsurerEmail(testClaimId, {
      purpose: "Pre-Auth",
      from: "approvals@starhealth.in",
      subject: `Re: [${testClaimId}] Initial Sanction Query`,
      body: "Query resolved. Cashless pre-auth of Rs 40,000 is APPROVED.",
      receivedAt: "2026-11-29T14:30:00.000Z",
      messageId: msgIdReply,
      attachments: ["Approval_Letter_Official.pdf"],
    })

    const claim = E.getClaimById(testClaimId)
    assert(claim?.mails?.length === 2, "claim should now have 2 emails in thread")
    assert(claim?.mails?.[1].id === msgIdReply, "second email has distinct Message-ID")
    assert(claim?.mails?.[0].id === msgId1, "first email intact")
  })

  // Test 7: Safely clean up existing duplicates using deduplicateClaimMails
  await step("deduplicateClaimMails removes duplicate rows safely and preserves distinct emails", () => {
    const testClaimWithDups: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-DUPS-002",
      mails: [
        {
          id: "<msg-dup-1@insurer.com>",
          messageId: "<msg-dup-1@insurer.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:00:00.000Z",
          from: "tpa@insurer.com",
          to: "desk@hospital.org",
          subject: "Pre-Auth Acknowledged",
          body: "Acknowledged receipt",
          attachments: ["Ack.pdf"],
          by: "sync",
        },
        // Duplicate copy 1
        {
          id: "<msg-dup-1@insurer.com>",
          messageId: "<msg-dup-1@insurer.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:00:00.000Z",
          from: "tpa@insurer.com",
          to: "desk@hospital.org",
          subject: "Pre-Auth Acknowledged",
          body: "Acknowledged receipt",
          attachments: ["Ack.pdf", "Extra.pdf"],
          by: "sync",
        },
        // Duplicate copy 2 with MAIL-xxx id but matching Message-ID
        {
          id: "MAIL-HISTORICAL-DUP",
          messageId: "<msg-dup-1@insurer.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:00:00.000Z",
          from: "tpa@insurer.com",
          to: "desk@hospital.org",
          subject: "Pre-Auth Acknowledged",
          body: "Acknowledged receipt",
          attachments: ["Ack.pdf"],
          by: "sync",
        },
        // Legitimate second email
        {
          id: "<msg-dup-2@insurer.com>",
          messageId: "<msg-dup-2@insurer.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T12:00:00.000Z",
          from: "tpa@insurer.com",
          to: "desk@hospital.org",
          subject: "Sanction Granted",
          body: "Approved 50000",
          attachments: ["Sanction.pdf"],
          by: "sync",
        },
      ],
    }

    const changed = E.deduplicateClaimMails(testClaimWithDups)
    assert(changed === true, "deduplicateClaimMails should return true when duplicates removed")
    assert(testClaimWithDups.mails?.length === 2, `expected 2 distinct emails, got ${testClaimWithDups.mails?.length}`)
    assert(testClaimWithDups.mails?.[0].id === "<msg-dup-1@insurer.com>", "first email retained")
    assert(testClaimWithDups.mails?.[0].attachments.includes("Extra.pdf"), "attachments merged from duplicate")
    assert(testClaimWithDups.mails?.[1].id === "<msg-dup-2@insurer.com>", "second distinct email retained")
  })

  // Test 8: Deduplication without Message-ID (fallback to signature)
  await step("Fallback signature deduplication catches duplicates lacking Message-ID", () => {
    const testClaimNoMid: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-NOMID-003",
      mails: [
        {
          id: "MAIL-LEGACY-1",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "claims@star.in",
          to: "desk@hospital.org",
          subject: "Deficiency Notice",
          body: "Send discharge summary",
          attachments: ["notice.pdf"],
          by: "sync",
        },
        {
          id: "MAIL-LEGACY-2",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "claims@star.in",
          to: "desk@hospital.org",
          subject: "Deficiency Notice",
          body: "Send discharge summary",
          attachments: ["notice.pdf"],
          by: "sync",
        },
      ],
    }

    const changed = E.deduplicateClaimMails(testClaimNoMid)
    assert(changed === true, "fallback deduplication should remove identical signature duplicate")
    assert(testClaimNoMid.mails?.length === 1, "exactly 1 copy retained")
  })

  // Test 9: Cross-matching between synthetic MAIL-xxx and server Message-ID entry
  await step("Cross-matching between synthetic MAIL-xxx and server Message-ID merges into 1 genuine record", () => {
    const claimCross: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-CROSS-004",
      mails: [
        {
          id: "MAIL-HISTORICAL-999",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:00:00.000Z",
          from: "insurer",
          to: "insurance.desk@hospital",
          subject: "Pre-Auth Initial Sanction: CLM-TEST-CROSS-004",
          body: "Sanctioned amount Rs 35,000 against request.",
          attachments: ["Draft_Sanction.pdf"],
          by: "local-user",
        },
        {
          id: "<real-server-id-888@tpa.com>",
          messageId: "<real-server-id-888@tpa.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:02:00.000Z",
          from: "desk@tpa.com",
          to: "insurance.desk@hospital",
          subject: "Pre-Auth Initial Sanction: CLM-TEST-CROSS-004",
          body: "Sanctioned amount Rs 35,000 against request.",
          attachments: ["Official_Letter.pdf"],
          by: "mailbox-sync",
        },
      ],
    }

    const changed = E.deduplicateClaimMails(claimCross)
    assert(changed === true, "deduplicateClaimMails should merge the synthetic and server copies")
    assert(claimCross.mails?.length === 1, `expected 1 mail, got ${claimCross.mails?.length}`)
    const merged = claimCross.mails![0]
    assert(merged.id === "<real-server-id-888@tpa.com>", "id should be upgraded to genuine server ID")
    assert(merged.messageId === "<real-server-id-888@tpa.com>", "messageId upgraded")
    assert(merged.attachments.includes("Draft_Sanction.pdf") && merged.attachments.includes("Official_Letter.pdf"), "attachments merged from both copies")
  })

  // Test 10: cleanupAllDuplicateMails physically updates stored claims
  await step("cleanupAllDuplicateMails removes duplicates from localStorage cases", () => {
    const raw = JSON.parse(volatileGetItem("hospai_insurance_cases_v2") || "[]")
    const withDupCase: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-CLEANUP-005",
      mails: [
        {
          id: "MAIL-D1",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "tpa@care.in",
          to: "desk@hospital.org",
          subject: "Approval Letter",
          body: "Approved in full",
          attachments: ["Appr.pdf"],
          by: "sync",
        },
        {
          id: "MAIL-D2",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "tpa@care.in",
          to: "desk@hospital.org",
          subject: "Approval Letter",
          body: "Approved in full",
          attachments: ["Appr.pdf"],
          by: "sync",
        },
      ],
    }
    raw.push(withDupCase)
    volatileSetItem("hospai_insurance_cases_v2", JSON.stringify(raw))

    const stats = E.cleanupAllDuplicateMails()
    assert(stats.removedDuplicates >= 1, "at least 1 duplicate removed")

    const reloaded = E.getClaimById("CLM-TEST-CLEANUP-005")
    assert(reloaded?.mails?.length === 1, "case in storage now has exactly 1 mail")
  })

  // Test 11: Subject prefix and tag variations are merged (e.g. Re:, [CLM-xxx], - Patient Name)
  await step("Subject variations (case tags, Re: prefixes, trailing patient names) are properly recognized as duplicates", () => {
    const claimSubjVar: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-SUBJ-006",
      mails: [
        {
          id: "MAIL-SUBJ-1",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "tpa@care.in",
          to: "desk@hospital.org",
          subject: "Pre-Auth Approval: Cashless Granted — Rohan Verma",
          body: "Approved Limit: Rs 50,000. Pre-Auth Code: AUTH-CARE-999. Status: APPROVED",
          attachments: ["Doc1.pdf"],
          by: "desk",
        },
        {
          id: "<cagw-server-subj@gmail.com>",
          messageId: "<cagw-server-subj@gmail.com>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:02:00.000Z",
          from: "tpa@care.in",
          to: "desk@hospital.org",
          subject: "Re: [CLM-TEST-SUBJ-006] Pre-Auth Approval: Cashless Granted",
          body: "Approved Limit: Rs 50,000. Pre-Auth Code: AUTH-CARE-999. Status: APPROVED\n\nConfidentiality Notice: Privileged email...",
          attachments: ["Doc2.pdf"],
          by: "mailbox-sync",
        },
      ],
    }

    const changed = E.deduplicateClaimMails(claimSubjVar)
    assert(changed === true, "should merge subject variation duplicates")
    assert(claimSubjVar.mails?.length === 1, `expected 1 mail, got ${claimSubjVar.mails?.length}`)
    assert(claimSubjVar.mails![0].id === "<cagw-server-subj@gmail.com>", "upgraded to genuine server ID")
    assert(claimSubjVar.mails![0].attachments.length === 2, "attachments merged")
  })

  // Test 12: Cross-merging with serverMails parameter in cleanupAllDuplicateMails
  await step("cleanupAllDuplicateMails(serverMails) upgrades legacy claim records in storage using server emails", () => {
    const raw = JSON.parse(volatileGetItem("hospai_insurance_cases_v2") || "[]")
    const testClaimLegacy: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-SERVERMERGE-007",
      mails: [
        {
          id: "MAIL-LEGACY-007",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T11:00:00.000Z",
          from: "insurer",
          to: "insurance.desk@hospital",
          subject: "Pre-Auth Sanctioned: CLM-TEST-SERVERMERGE-007",
          body: "Amount sanctioned: 45000",
          attachments: ["Legacy.pdf"],
          by: "desk",
        },
      ],
    }
    raw.push(testClaimLegacy)
    volatileSetItem("hospai_insurance_cases_v2", JSON.stringify(raw))

    const serverMails = [
      {
        id: "<msg-canonical-server-007@star.in>",
        messageId: "<msg-canonical-server-007@star.in>",
        caseId: "CLM-TEST-SERVERMERGE-007",
        direction: "in" as const,
        from: "claims@star.in",
        to: "insurance.desk@hospital",
        subject: "[CLM-TEST-SERVERMERGE-007] Pre-Auth Sanctioned",
        body: "Amount sanctioned: 45000\n\nRegards,\nStar Health Desk",
        attachments: ["Canonical_Letter.pdf"],
        at: "2026-11-28T11:00:00.000Z",
        by: "mailbox-sync",
      },
    ]

    const stats = E.cleanupAllDuplicateMails(serverMails)
    assert(stats.mergedWithServer >= 1, "should report at least 1 server merge")

    const reloaded = E.getClaimById("CLM-TEST-SERVERMERGE-007")
    assert(reloaded?.mails?.length === 1, "still exactly 1 mail in claim")
    assert(reloaded?.mails?.[0].id === "<msg-canonical-server-007@star.in>", "legacy ID upgraded to canonical server ID")
    assert(reloaded?.mails?.[0].messageId === "<msg-canonical-server-007@star.in>", "canonical Message-ID saved")
    assert(reloaded?.mails?.[0].attachments.includes("Legacy.pdf") && reloaded?.mails?.[0].attachments.includes("Canonical_Letter.pdf"), "attachments merged")
  })

  // Test 13: Strict preservation of genuine conversation replies
  await step("Genuine replies (different direction, different query content) are NEVER merged", () => {
    const threadClaim: ComprehensiveClaimRecord = {
      ...dummyClaim,
      id: "CLM-TEST-GENUINEREPLY-008",
      mails: [
        {
          id: "MAIL-OUT-001",
          direction: "out",
          purpose: "Pre-Auth",
          at: "2026-11-28T09:00:00.000Z",
          from: "insurance.desk@hospital",
          to: "tpa@star.in",
          subject: "Pre-Auth Request: CLM-TEST-GENUINEREPLY-008",
          body: "Please approve pre-auth for Rs 50,000",
          attachments: ["RequestForm.pdf"],
          by: "desk",
        },
        {
          id: "<inbound-query-001@star.in>",
          messageId: "<inbound-query-001@star.in>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T10:00:00.000Z",
          from: "tpa@star.in",
          to: "insurance.desk@hospital",
          subject: "Re: Pre-Auth Request: CLM-TEST-GENUINEREPLY-008",
          body: "Query: Please share chest X-Ray and physician notes.",
          attachments: ["QueryForm.pdf"],
          by: "mailbox-sync",
        },
        {
          id: "MAIL-OUT-002",
          direction: "out",
          purpose: "Query Response",
          at: "2026-11-28T11:00:00.000Z",
          from: "insurance.desk@hospital",
          to: "tpa@star.in",
          subject: "Re: Pre-Auth Request: CLM-TEST-GENUINEREPLY-008",
          body: "Attached chest X-Ray report.",
          attachments: ["XRay.pdf"],
          by: "desk",
        },
        {
          id: "<inbound-approval-002@star.in>",
          messageId: "<inbound-approval-002@star.in>",
          direction: "in",
          purpose: "Pre-Auth",
          at: "2026-11-28T12:00:00.000Z",
          from: "tpa@star.in",
          to: "insurance.desk@hospital",
          subject: "Re: Pre-Auth Request: CLM-TEST-GENUINEREPLY-008",
          body: "Approved for Rs 50,000. Approval Code: AUTH-888.",
          attachments: ["SanctionLetter.pdf"],
          by: "mailbox-sync",
        },
      ],
    }

    const changed = E.deduplicateClaimMails(threadClaim)
    assert(changed === false, "deduplicateClaimMails should NOT modify a genuine conversation thread")
    assert(threadClaim.mails?.length === 4, `expected all 4 distinct thread messages preserved, got ${threadClaim.mails?.length}`)
  })

  // Cleanup test cases from localStorage
  const finalCases = JSON.parse(volatileGetItem("hospai_insurance_cases_v2") || "[]")
  const cleaned = finalCases.filter((c: any) => !c.id.startsWith("CLM-TEST-"))
  volatileSetItem("hospai_insurance_cases_v2", JSON.stringify(cleaned))

  console.log("\n--- TEST SUMMARY ---")
  const passed = results.filter((r) => r.startsWith("PASS")).length
  const failed = results.filter((r) => r.startsWith("FAIL")).length
  console.log(`Total: ${results.length} | Passed: ${passed} | Failed: ${failed}`)

  process.exit(failed > 0 ? 1 : 0) // the insurance service keeps timers running
})()
