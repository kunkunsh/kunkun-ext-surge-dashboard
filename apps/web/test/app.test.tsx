// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { App } from "../src/App.js";

describe("@surge-dashboard/web App", () => {
  afterEach(() => {
    cleanup();
  });

  it("validates proxyOrigin in UI without throwing during render on partial or non-loopback input (P2-3)", () => {
    render(<App />);

    const proxyInput = screen.getByLabelText("Companion Proxy URL (Loopback Only)");
    fireEvent.change(proxyInput, { target: { value: "http://[" } });
    expect(screen.getByRole("alert").textContent).toContain(
      "valid http:// loopback URL",
    );

    fireEvent.change(proxyInput, {
      target: { value: "http://192.168.1.50:6179" },
    });
    expect(screen.getByRole("alert").textContent).toContain("loopback");

    fireEvent.change(proxyInput, {
      target: { value: "http://127.0.0.1:6179" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
