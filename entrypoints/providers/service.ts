import { services } from '../config/option';
import { chromeEngineOf } from './registry';
import type { ProviderTask } from './request';
import microsoft from './translate/microsoft';
import google from './translate/google';
import { chromeAI } from './translate/chrome-builtin-ai';
import tinytranslate from './translate/tinytranslate';
import { chatServices } from './llm/chat';

function native({ origin, route, signal, timeout, batchKey }: ProviderTask) {
    const settings = { engine: chromeEngineOf(route.service), sources: route.sources, to: route.to };
    return chromeAI.translate(origin, settings, signal, timeout, batchKey);
}

export const _service: Record<string, (task: ProviderTask) => Promise<string>> = {
    [services.microsoft]: microsoft,
    [services.google]: google,
    [services.chromeTranslator]: native,
    [services.chromeGemma]: native,
    [services.tinytranslate]: tinytranslate,
    ...chatServices,
};
