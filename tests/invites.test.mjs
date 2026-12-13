import assert from "node:assert/strict";
import { mock, test } from "node:test";

process.env.RESEND_API_KEY = "test";
process.env.EMAIL_FROM = "teacher@example.org";
process.env.FRONTEND_URL = "https://example.org";

const send = mock.fn();
const remove = mock.fn();
mock.module("resend", {
  namedExports: { Resend: class { emails = { send }; } },
});
mock.module("../dist/src/lib/auth.js", {
  namedExports: {
    auth: { api: { getSession: async () => ({ user: { id: "t1", role: "teacher" } }) } },
  },
});
mock.module("../dist/src/db/db.js", {
  namedExports: {
    db: {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [{ id: 2, name: "Math" }] }) }),
      }),
      insert: () => ({
        values: (invite) => ({ returning: async () => [{ ...invite, id: 42 }] }),
      }),
      delete: () => ({ where: remove }),
    },
  },
});

const { default: router } = await import("../dist/routes/invites.js");

function inviteStudent() {
  const body = { email: "student@example.org", classId: 2 };
  return new Promise((resolve, reject) => {
    const res = {
      status(code) { this.code = code; return this; },
      json(data) { resolve({ status: this.code, data }); },
    };
    router({ method: "POST", url: "/", headers: {}, body }, res, reject);
  });
}

test("a rejected sender rolls back the invite and keeps provider details private", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const message = "The example.org domain is not verified.";
  send.mock.mockImplementationOnce(async () => ({ error: { message } }));
  remove.mock.resetCalls();

  const result = await inviteStudent();

  assert.equal(remove.mock.callCount(), 1);
  assert.equal(result.status, 502);
  assert.equal(result.data.message, "Could not send the invitation email. Please contact your administrator.");
  assert.equal(log.mock.calls[0].arguments[0].cause.message, message);
});

test("successful delivery keeps the student invitation", async () => {
  send.mock.mockImplementationOnce(async () => ({ error: null }));
  remove.mock.resetCalls();

  const result = await inviteStudent();

  assert.equal(result.status, 201);
  assert.equal(result.data.data.role, "student");
  assert.equal(result.data.data.classId, 2);
  assert.equal(remove.mock.callCount(), 0);
});

test("a failed rollback reports an internal error without exposing the query", async (t) => {
  t.mock.method(console, "error", () => {});
  send.mock.mockImplementationOnce(async () => ({ error: { message: "Rejected" } }));
  remove.mock.mockImplementationOnce(async () => { throw new Error("DELETE failed"); });

  assert.deepEqual(await inviteStudent(), {
    status: 500,
    data: { message: "Failed to create invite" },
  });
});
