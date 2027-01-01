import type { ProviderTask } from '../request';
import { tinyTranslateHost } from '../tinytranslate/host';

export default function translateWithTinyTranslate(task: ProviderTask): Promise<string> {
    return tinyTranslateHost.translate(task);
}
