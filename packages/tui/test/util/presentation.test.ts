import { expect, test } from "bun:test"
import { sessionEpilogue } from "../../src/util/presentation"

test("formats session continuation summary", () => {
  const epilogue = sessionEpilogue({ title: "A session", sessionID: "ses_123" })
  expect(epilogue).toContain("A session")
  expect(epilogue).toContain("opencode -s ses_123")
})

// The bug: leaving an attached TUI (e.g. a skein worker's server) printed the
// bare `opencode -s` resume, which starts a new standalone instance instead
// of reattaching to the server that still owns the session.
test("attached session epilogue resumes by attaching to the same server", () => {
  const epilogue = sessionEpilogue({ title: "A session", sessionID: "ses_123", attachURL: "http://127.0.0.1:4096" })
  expect(epilogue).toContain("opencode attach http://127.0.0.1:4096 -s ses_123")
  expect(epilogue).not.toContain("opencode -s ses_123")
})
