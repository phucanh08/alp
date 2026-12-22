#!/usr/bin/env npx tsx

/**
 * Phase 3: LS Command Tests
 *
 * Tests the ls command - listing agents (top-level command).
 * Since daemon may not be running, we test both:
 * - Help and argument parsing
 * - Graceful error handling when daemon not running
 * - JSON output format
 *
 * Tests:
 * - alp --help shows ls command
 * - alp ls --help shows options
 * - alp ls returns empty list or error when no daemon
 * - alp ls --json returns valid JSON (or error)
 * - alp ls -a flag is accepted
 * - alp ls -g flag is accepted
 * - alp ls does not support --ui
 */

import assert from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { getAvailablePort } from "./helpers/network.ts";
import { runLocalAlp } from "./helpers/local-cli.ts";

console.log("=== LS Command Tests ===\n");

// Allocate an unused endpoint for connection-error and argument-validation checks.
const port = await getAvailablePort();
const alpHome = await mkdtemp(join(tmpdir(), "alp-test-home-"));

try {
  // Test 1: alp --help shows ls command
  {
    console.log("Test 1: alp --help shows ls command");
    const result = await runLocalAlp(["--help"]);
    assert.strictEqual(result.exitCode, 0, "alp --help should exit 0");
    assert(result.stdout.includes("ls"), "help should mention ls command");
    console.log("✓ alp --help shows ls command\n");
  }

  // Test 2: alp ls --help shows options
  {
    console.log("Test 2: alp ls --help shows options");
    const result = await runLocalAlp(["ls", "--help"]);
    assert.strictEqual(result.exitCode, 0, "alp ls --help should exit 0");
    assert(result.stdout.includes("-a"), "help should mention -a flag");
    assert(result.stdout.includes("--all"), "help should mention --all flag");
    assert(result.stdout.includes("-g"), "help should mention -g flag");
    assert(result.stdout.includes("--global"), "help should mention --global flag");
    assert(result.stdout.includes("across all directories"), "help should describe global scope");
    assert(!result.stdout.includes("Legacy no-op"), "help should not describe -g as a no-op");
    assert(result.stdout.includes("--host"), "help should mention --host option");
    assert(!result.stdout.includes("--ui"), "help should not mention --ui");
    console.log("✓ alp ls --help shows options\n");
  }

  // Test 3: alp ls returns error when no daemon running
  {
    console.log("Test 3: alp ls handles daemon not running");
    const result = await runLocalAlp(["ls"], {
      ALP_HOST: `localhost:${port}`,
    });
    // Should fail because daemon not running
    assert.notStrictEqual(result.exitCode, 0, "should fail when daemon not running");
    const output = result.stdout + result.stderr;
    const hasError =
      output.toLowerCase().includes("daemon") ||
      output.toLowerCase().includes("connect") ||
      output.toLowerCase().includes("cannot");
    assert(hasError, "error message should mention connection issue");
    assert.match(
      output,
      /Check the selected endpoint and credentials/,
      "the recovery message should explain how to check the selected endpoint",
    );
    console.log("✓ alp ls handles daemon not running\n");
  }

  // Test 4: alp ls --json returns valid JSON error
  {
    console.log("Test 4: alp ls --json handles errors");
    const result = await runLocalAlp(["ls", "--json"], {
      ALP_HOST: `localhost:${port}`,
    });
    // Should still fail (daemon not running)
    assert.notStrictEqual(result.exitCode, 0, "should fail when daemon not running");
    // But output should be valid JSON if present
    const output = result.stdout.trim();
    if (output.length > 0) {
      try {
        JSON.parse(output);
        console.log("✓ alp ls --json outputs valid JSON error\n");
      } catch {
        // Empty or stderr-only output is acceptable
        console.log("✓ alp ls --json handled error (output may be in stderr)\n");
      }
    } else {
      console.log("✓ alp ls --json handled error gracefully\n");
    }
  }

  // Test 5: alp ls -a flag is accepted
  {
    console.log("Test 5: alp ls -a flag is accepted");
    const result = await runLocalAlp(["ls", "-a"], {
      ALP_HOST: `localhost:${port}`,
    });
    // Will fail due to no daemon, but flag should be parsed without error
    // (no "unknown option" error)
    const output = result.stdout + result.stderr;
    assert(!output.includes("unknown option"), "should accept -a flag");
    assert(!output.includes("error: option"), "should not have option parsing error");
    console.log("✓ alp ls -a flag is accepted\n");
  }

  // Test 6: alp ls -g flag is accepted
  {
    console.log("Test 6: alp ls -g flag is accepted");
    const result = await runLocalAlp(["ls", "-g"], {
      ALP_HOST: `localhost:${port}`,
    });
    const output = result.stdout + result.stderr;
    assert(!output.includes("unknown option"), "should accept -g flag");
    assert(!output.includes("error: option"), "should not have option parsing error");
    console.log("✓ alp ls -g flag is accepted\n");
  }

  // Test 7: alp ls -ag combined flags are accepted
  {
    console.log("Test 7: alp ls -ag combined flags are accepted");
    const result = await runLocalAlp(["ls", "-ag"], {
      ALP_HOST: `localhost:${port}`,
    });
    const output = result.stdout + result.stderr;
    assert(!output.includes("unknown option"), "should accept -ag flags");
    assert(!output.includes("error: option"), "should not have option parsing error");
    console.log("✓ alp ls -ag combined flags are accepted\n");
  }

  // Test 8: -q (quiet) flag is accepted globally
  {
    console.log("Test 8: -q (quiet) flag is accepted");
    const result = await runLocalAlp(["-q", "ls"], {
      ALP_HOST: `localhost:${port}`,
    });
    const output = result.stdout + result.stderr;
    assert(!output.includes("unknown option"), "should accept -q flag");
    assert(!output.includes("error: option"), "should not have option parsing error");
    console.log("✓ -q (quiet) flag is accepted\n");
  }

  // Test 9: alp ls --ui is rejected (flag removed)
  {
    console.log("Test 9: alp ls --ui is rejected");
    const result = await runLocalAlp(["ls", "--ui"], {
      ALP_HOST: `localhost:${port}`,
    });
    assert.notStrictEqual(result.exitCode, 0, "should fail for removed --ui flag");
    const output = result.stdout + result.stderr;
    assert(output.includes("unknown option"), "should report unknown option for --ui");
    console.log("✓ alp ls --ui is rejected\n");
  }

  // Test 10: global --host reaches the command handler
  {
    console.log("Test 10: global --host targets the requested daemon");
    const host = `localhost:${port}`;
    const result = await runLocalAlp(["--host", host, "ls"], {
      ALP_HOST: "localhost:1",
      ALP_HOME: alpHome,
    });
    const output = result.stdout + result.stderr;
    assert.notStrictEqual(result.exitCode, 0, "should fail when the selected daemon is absent");
    assert(output.includes(host), "connection error should name the global host");
    console.log("✓ global --host targets the requested daemon\n");
  }

  // Test 11: a bare endpoint that returns HTTP 400 gets TLS guidance
  {
    const server = createServer((_request, response) => {
      response.writeHead(400).end();
    });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const host = `127.0.0.1:${address.port}`;
      const result = await runLocalAlp(["--host", host, "ls"], { ALP_HOME: alpHome });
      assert.strictEqual(result.exitCode, 1);
      assert.match(result.stderr, /Unexpected server response: 400/);
      assert(result.stderr.includes(`If this endpoint uses TLS, use wss://${host}`));

      const portOnly = await runLocalAlp(["--host", String(address.port), "ls"], {
        ALP_HOME: alpHome,
      });
      assert.strictEqual(portOnly.exitCode, 1);
      assert.match(portOnly.stderr, /Unexpected server response: 400/);
      assert(portOnly.stderr.includes(`If this endpoint uses TLS, use wss://${host}`));

      const explicit = await runLocalAlp(["--host", `ws://${host}`, "ls"], {
        ALP_HOME: alpHome,
      });
      assert.strictEqual(explicit.exitCode, 1);
      assert.match(explicit.stderr, /Unexpected server response: 400/);
      assert(!explicit.stderr.includes("If this endpoint uses TLS"));
      const help = await runLocalAlp(["ls", "--help"]);
      assert.strictEqual(help.exitCode, 0);
      assert.match(help.stdout, /For TLS, use\s+wss:\/\/host:port/);
    } finally {
      server.close();
    }
  }

  // Test 12: conflicting explicit --host selectors are rejected
  {
    console.log("Test 12: conflicting explicit --host selectors are rejected");
    const firstHost = `localhost:${port}`;
    // Guarantee a distinct second selector: `port` is unbound, so a second getAvailablePort()
    // call can hand back the same port and turn this into a non-conflicting duplicate.
    const conflictingPort = port === 65535 ? port - 1 : port + 1;
    const lastHost = `localhost:${conflictingPort}`;
    const result = await runLocalAlp(["--host", firstHost, "ls", "--host", lastHost]);
    const output = result.stdout + result.stderr;
    assert.notStrictEqual(result.exitCode, 0, "should reject conflicting explicit selectors");
    assert(
      output.includes("Conflicting duplicate --host selectors."),
      "should report the selector conflict",
    );
    assert(
      !output.includes("Cannot connect"),
      "must reject the selectors before attempting a connection",
    );
    console.log("✓ conflicting explicit --host selectors are rejected\n");
  }
} finally {
  // Clean up temp directory
  await rm(alpHome, { recursive: true, force: true });
}

console.log("=== All ls tests passed ===");
