import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createSupabaseResilientFetch,
  isJwtIssuedAtFutureError,
  isJwtExpiredError,
} from "../lib/supabase";

function makeFakeJwt(iatSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: "user-1", iat: iatSeconds })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("Supabase PGRST303 JWT Clock-Skew & Expiry Recovery", () => {
  it("detects PGRST303 JWT issued at future and JWT expired errors accurately", () => {
    assert.equal(
      isJwtIssuedAtFutureError({ code: "PGRST303", details: null, hint: null, message: "JWT issued at future" }),
      true
    );
    assert.equal(
      isJwtIssuedAtFutureError({ code: "PGRST303", message: "JWT expired" }),
      false
    );
    assert.equal(
      isJwtExpiredError({ code: "PGRST303", message: "JWT expired" }),
      true
    );
    assert.equal(
      isJwtExpiredError({ code: "PGRST303", message: "JWT issued at future" }),
      false
    );
  });

  it("retries PGRST303 'JWT issued at future' after waiting for server clock skew and succeeds transparently", async () => {
    const serverTimeSec = 1796980000;
    const futureToken = makeFakeJwt(serverTimeSec + 2); // 2s ahead of PostgREST clock
    const sleepCalls: number[] = [];
    let fetchCalls = 0;

    const resilientFetch = createSupabaseResilientFetch({
      baseFetch: async () => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return new Response(
            JSON.stringify({ code: "PGRST303", details: null, hint: null, message: "JWT issued at future" }),
            {
              status: 401,
              headers: {
                "content-type": "application/json",
                date: new Date(serverTimeSec * 1000).toUTCString(),
              },
            }
          );
        }
        return new Response(JSON.stringify([{ id: "1001" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const res = await resilientFetch("https://example.supabase.co/rest/v1/permits?select=*", {
      headers: { Authorization: `Bearer ${futureToken}` },
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data, [{ id: "1001" }]);
    assert.equal(fetchCalls, 2);
    assert.equal(sleepCalls.length, 1);
    assert.equal(sleepCalls[0], 2400); // 2000ms skew + 400ms safety margin
  });

  it("refreshes session once on PGRST303 'JWT expired' and retries with fresh Bearer token", async () => {
    const seenAuthHeaders: string[] = [];
    let refreshCount = 0;

    const resilientFetch = createSupabaseResilientFetch({
      baseFetch: async (_input, init) => {
        const auth = new Headers(init?.headers).get("Authorization") || "";
        seenAuthHeaders.push(auth);
        if (seenAuthHeaders.length === 1) {
          return new Response(
            JSON.stringify({ code: "PGRST303", details: null, hint: null, message: "JWT expired" }),
            { status: 401, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(JSON.stringify([{ id: "2002" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      refreshAccessToken: async () => {
        refreshCount += 1;
        return "fresh-access-token";
      },
      sleep: async () => {},
    });

    const res = await resilientFetch("https://example.supabase.co/rest/v1/permits?select=*", {
      headers: { Authorization: "Bearer expired-token" },
    });

    assert.equal(res.status, 200);
    assert.equal(refreshCount, 1);
    assert.deepEqual(seenAuthHeaders, ["Bearer expired-token", "Bearer fresh-access-token"]);
  });

  it("never intercepts /auth/v1/ requests and stops after bounded retries if PGRST303 persists", async () => {
    let authCalls = 0;
    const authFetch = createSupabaseResilientFetch({
      baseFetch: async () => {
        authCalls += 1;
        return new Response(
          JSON.stringify({ code: "PGRST303", message: "JWT issued at future" }),
          { status: 401, headers: { "content-type": "application/json" } }
        );
      },
      sleep: async () => {},
    });

    const authRes = await authFetch("https://example.supabase.co/auth/v1/token?grant_type=refresh_token");
    assert.equal(authRes.status, 401);
    assert.equal(authCalls, 1);

    let restCalls = 0;
    const sleepCalls: number[] = [];
    const persistentFetch = createSupabaseResilientFetch({
      baseFetch: async () => {
        restCalls += 1;
        return new Response(
          JSON.stringify({ code: "PGRST303", message: "JWT issued at future" }),
          { status: 401, headers: { "content-type": "application/json" } }
        );
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      futureRetryDelaysMs: [100, 200, 300],
    });

    const restRes = await persistentFetch("https://example.supabase.co/rest/v1/permits");
    assert.equal(restRes.status, 401);
    assert.equal(restCalls, 4); // 1 initial + 3 retries
    assert.deepEqual(sleepCalls, [100, 200, 300]);
  });
});
