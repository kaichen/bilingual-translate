import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateConfig, type ConfigCheckSnapshot } from "../entrypoints/config/config-check";
import { services } from "../entrypoints/config/option";

const tipMock = vi.hoisted(() => ({ sendErrorMessage: vi.fn() }));
vi.mock("../entrypoints/ui/tip", () => tipMock);
const mockConfig = vi.hoisted(() => ({
  service: "tinytranslate",
  sourceLanguages: ["en"],
  to: "zh-Hans",
  validation: { valid: true } as { valid: boolean; reason?: string },
}));
vi.mock("../entrypoints/config/config", () => ({ config: mockConfig }));

import { checkConfig, resetReadyModelCache } from "../entrypoints/config/check";

const ok: ConfigCheckSnapshot = {
  service: services.deepseek,
  token: { [services.deepseek]: "sk-xxx" },
  model: { [services.deepseek]: "deepseek-chat" },
  customModel: {},
  display: 1,
};

describe("validateConfig — 纯配置校验（不读 config、不弹 toast）", () => {
  it("完整 AI 配置通过", () => {
    expect(validateConfig(ok)).toEqual({ valid: true });
  });

  it("缺 token → 不通过", () => {
    const r = validateConfig({ ...ok, token: {} });
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("令牌");
  });

  it("已移除的服务不能通过校验", () => {
    const r = validateConfig({ ...ok, service: "deeplx" });
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("重新选择");
  });

  it.each([services.microsoft, services.google, services.chromeTranslator, services.tinytranslate, services.chromeGemma])("%s 不需要令牌和模型", (service) => {
    expect(validateConfig({ ...ok, service, token: {}, model: {} }).valid).toBe(true);
  });

  it("AI 服务缺模型 → 不通过", () => {
    const r = validateConfig({ ...ok, model: {} });
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("模型");
  });

  it("谷歌单语模式 → 不通过", () => {
    const r = validateConfig({ ...ok, service: services.google, token: {}, model: {}, display: 0 });
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("双语");
  });
});

describe("checkConfig — 本地模型就绪态校验", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    resetReadyModelCache();
    tipMock.sendErrorMessage.mockReset();
    sendMessage.mockReset();
    mockConfig.service = services.tinytranslate;
    mockConfig.sourceLanguages = ["en"];
    mockConfig.to = "zh-Hans";
    mockConfig.validation = { valid: true };
    vi.stubGlobal("browser", { runtime: { sendMessage } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("localModel 就绪时放行并缓存同组合", async () => {
    sendMessage.mockResolvedValue({ availability: "available", message: "就绪" });
    expect(await checkConfig()).toBe(true);
    expect(await checkConfig()).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      type: "getLocalModelStatus",
      settings: { sources: ["en"], to: "zh-Hans" },
    });
    expect(tipMock.sendErrorMessage).not.toHaveBeenCalled();
  });

  it("localModel 未就绪时拒绝并提示去设置下载", async () => {
    sendMessage.mockResolvedValue({ availability: "downloadable", message: "需下载" });
    expect(await checkConfig()).toBe(false);
    expect(tipMock.sendErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("下载"),
    );
  });

  it("localModel 状态查询异常时兜底提示", async () => {
    sendMessage.mockRejectedValue(new Error("offline"));
    expect(await checkConfig()).toBe(false);
    expect(tipMock.sendErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("翻译服务"),
    );
  });

  it("切换不同本地服务时不误命中缓存", async () => {
    sendMessage.mockResolvedValue({ availability: "available", message: "就绪" });
    expect(await checkConfig()).toBe(true);
    mockConfig.service = services.chromeTranslator;
    sendMessage.mockResolvedValue({ availability: "downloadable", message: "需下载" });
    expect(await checkConfig()).toBe(false);
    expect(sendMessage).toHaveBeenNthCalledWith(2, {
      type: "getChromeAIStatus",
      settings: { engine: "translator", sources: ["en"], to: "zh-Hans" },
    });
  });

  it("在线服务不查询本地模型状态", async () => {
    mockConfig.service = services.microsoft;
    expect(await checkConfig()).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
