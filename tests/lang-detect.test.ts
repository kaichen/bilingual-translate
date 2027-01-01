import { describe, expect, it } from "vitest";
import { detectLanguageCode, detectTrigramLanguage, hasLetter, scanCommonScripts, commonScriptCounts } from "../entrypoints/utils/lang-detect";
import { detectlang, detectTextLanguage, shouldSkipTranslation } from "../entrypoints/utils/common";

describe("detectLanguageCode — 单趟查表与三元组引擎边界等价性", () => {
  it("空文本、纯数字标点空白与短希伯来语返回 und", () => {
    expect(detectLanguageCode("")).toBe("und");
    expect(detectLanguageCode("123456 !@#$%^&*() \n\t　")).toBe("und");
    expect(detectLanguageCode("שלום עולם")).toBe("und");
    // 只有 script 标点/组合符号但无任何 \p{L} 字母时仍返回 und
    expect(detectLanguageCode("،؛؟")).toBe("und");
    expect(detectLanguageCode("ँंः")).toBe("und");
  });

  it("中文混杂假名归为 jpn，纯汉字归为 cmn，韩文归为 kor", () => {
    expect(detectLanguageCode("東京都渋谷区")).toBe("cmn");
    expect(detectLanguageCode("東京都渋谷区からログインしてください")).toBe("jpn");
    expect(detectLanguageCode("漢字とひらがな")).toBe("jpn");
    expect(detectLanguageCode("안녕하세요 세계")).toBe("kor");
  });

  it("覆盖全部单语言 Script（含泰国、希腊、天城文、孟加拉、泰卢固、泰米尔、古吉拉特、卡纳达、马拉雅拉姆、缅甸、古木基、埃塞俄比亚、僧伽罗、爪哇）", () => {
    expect(detectLanguageCode("สวัสดีครับ")).toBe("tha");
    expect(detectLanguageCode("Ελληνικά")).toBe("ell");
    expect(detectLanguageCode("বাংলা")).toBe("ben");
    expect(detectLanguageCode("नमस्ते")).toBe("hin");
    expect(detectLanguageCode("తెలుగు")).toBe("tel");
    expect(detectLanguageCode("தமிழ்")).toBe("tam");
    expect(detectLanguageCode("ગુજરાતી")).toBe("guj");
    expect(detectLanguageCode("ಕನ್ನಡ")).toBe("kan");
    expect(detectLanguageCode("മലയാളം")).toBe("mal");
    expect(detectLanguageCode("မြန်မာ")).toBe("mya");
    expect(detectLanguageCode("ਪੰਜਾਬੀ")).toBe("pan");
    expect(detectLanguageCode("አማርኛ")).toBe("amh");
    expect(detectLanguageCode("සිංහල")).toBe("sin");
    expect(detectLanguageCode("ꦗꦮ")).toBe("jav");
  });

  it("正确识别拉丁、西里尔与阿拉伯主要语言（含非模型字符 overflow 混排）", () => {
    expect(detectLanguageCode("This is a reasonably long English sentence with emoji 😀 and smart quotes.")).toBe("eng");
    expect(detectLanguageCode("Bonjour tout le monde, ceci est une phrase en français avec l’apostrophe typographique et liberté.")).toBe("fra");
    expect(detectLanguageCode("Während der Ausgrabungen entdeckte Marie Hackin größere Kellerräume für Straße und Öffentlichkeit.")).toBe("deu");
    expect(detectLanguageCode("Esta es una oración suficientemente larga en español para comprobar la detección del idioma.")).toBe("spa");
    expect(detectLanguageCode("Todos os seres humanos nascem livres e iguais em dignidade e em direitos.")).toBe("por");
    expect(detectLanguageCode("Tutti gli esseri umani nascono liberi ed eguali in dignità e diritti.")).toBe("ita");
    expect(detectLanguageCode("Alle mensen worden vrij en gelijk in waardigheid en rechten geboren.")).toBe("nld");
    expect(detectLanguageCode("Wszyscy ludzie rodzą się wolni i równi pod względem swej godności i swych praw.")).toBe("pol");
    expect(detectLanguageCode("Bütün insanlar hür, haysiyet ve haklar bakımından eşit doğarlar.")).toBe("tur");
    expect(detectLanguageCode("Tất cả mọi người sinh ra đều được tự do và bình đẳng về nhân phẩm và quyền.")).toBe("vie");
    expect(detectLanguageCode("Semua orang dilahirkan merdeka dan mempunyai martabat dan hak-hak yang sama.")).toBe("ind");
    expect(detectLanguageCode("Все люди рождаются свободными и равными в своем достоинстве и правах. OpenAI API")).toBe("rus");
    expect(detectLanguageCode("Всі люди народжуються вільними і рівними у своїй гідності та правах.")).toBe("ukr");
    expect(detectLanguageCode("Всички хора се раждат свободни и равни по достойнство и права.")).toBe("bul");
    expect(detectLanguageCode("Сва људска бића рађају се слободна и једнака у достојанству и правима.")).toBe("srp");
    expect(detectLanguageCode("Усе людзі нараджаюцца свабоднымі і роўнымі ў сваёй годнасці і правах.")).toBe("bel");
    expect(detectLanguageCode("يولد جميع الناس أحرارًا متساوين في الكرامة والحقوق وهم قد وهبوا عقلاً وضميرًا.")).toBe("arb");
  });

  it("特殊大小写（土耳其 İ、希腊 Σ、补充平面字母）回退后不污染后续纯 ASCII 计数", () => {
    // 触发 U+0130 (İ -> i\u0307) 回退，且前段先出现大量纯 ASCII 单词以覆盖 directCnt 脏槽位清零
    const trWithDottedI = "Bütün insanlar hür, haysiyet ve haklar bakımından eşit doğarlar. Akıl ve vicdana sahiptirler ve birbirlerine karşı kardeşlik zihniyeti ile hareket etmelidirler. İstanbul.";
    expect(detectLanguageCode(trWithDottedI)).toBe("tur");
    // 紧接着调用纯 ASCII 英文与法文，确保 directCnt 脏槽位已清零
    expect(detectLanguageCode("The quick brown fox jumps over the lazy dog in the park every morning.")).toBe("eng");
    expect(detectLanguageCode("Bonjour tout le monde, ceci est une phrase en francais pour tester le cache.")).toBe("fra");

    // 触发 U+03A3 (希腊 Sigma) 回退
    const mixedSigma = "The word ΣΙΓΜΑ means sigma in English sentences and this text is mostly English words.";
    expect(detectLanguageCode(mixedSigma)).toBe("eng");
    expect(detectLanguageCode("This is another clean English sentence right after Greek sigma fallback.")).toBe("eng");

    // 触发补充平面小写字母（Deseret U+10400）回退
    const withDeseret = "𐐀 " + "This is a long English paragraph used to test non-BMP lowercase fallback cleanly.";
    expect(detectLanguageCode(withDeseret)).toBe("eng");
  });

  it("代理对、孤立代理项与 2048 字符截断边界安全", () => {
    // 孤立高代理项 + 字母
    expect(detectLanguageCode("\uD83D Hello world this is a simple English sentence for testing surrogate safety.")).toBe("eng");
    // 2047 处正好放高代理项、2048 处放低代理项（原代码 slice(0, 2048) 会截断代理对）
    const boundaryText = "The quick brown fox jumps over the lazy dog. ".repeat(46).slice(0, 2047) + "😀trailing";
    expect(detectLanguageCode(boundaryText)).toBe("eng");
    // 纯 emoji 无字母
    expect(detectLanguageCode("😀🎉🚀🔥")).toBe("und");
    // 增补平面汉字 (U+20000 𠀀)
    expect(detectLanguageCode("𠀀𠀁𠀂")).toBe("cmn");
    expect(detectTextLanguage("𠀀𠀁𠀂", "en")).toEqual({ language: "zh-Hans", certain: true });
    expect(hasLetter("𠀀")).toBe(true);
    expect(hasLetter("😀")).toBe(false);
    expect(shouldSkipTranslation("😀🎉", "en")).toBe(true);
    expect(shouldSkipTranslation("𠀀", "en")).toBe(false);
  });

  it("hasLetter 与 scanCommonScripts 与 Unicode 正则语义严格一致", () => {
    const samples = [
      "",
      "   \t\n\u3000",
      "123456!@#",
      "Hello, world!",
      "日本語のテキスト123",
      "中文English混合",
      "한국어 테스트",
      "Привет мир!",
      "مرحبا بالعالم",
      "שלום",
      "𠀀😀a",
      "\uD800\uDC00",
    ];
    const reScripts = /([\p{Script=Hiragana}\p{Script=Katakana}])|(\p{Script=Han})|(\p{Script=Hangul})|(\p{Script=Cyrillic})|(\p{Script=Latin})|(\p{L})/gu;
    for (const s of samples) {
      expect(hasLetter(s)).toBe(/\p{L}/u.test(s));
      const expected = [0, 0, 0, 0, 0, 0];
      reScripts.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = reScripts.exec(s)) !== null) {
        for (let i = 0; i < 6; i++) {
          if (m[i + 1] !== undefined) {
            expected[i]++;
            break;
          }
        }
      }
      const total = scanCommonScripts(s);
      expect(Array.from(commonScriptCounts.subarray(0, 6))).toEqual(expected);
      expect(total).toBe(expected.reduce((a, b) => a + b, 0));
    }
  });

  it("detectTrigramLanguage 纯 ASCII Latin 与 detectLanguageCode 一致，detectlang 映射正确", () => {
    const en = "This is a reasonably long English sentence used for language detection.";
    expect(detectTrigramLanguage(en, "Latin", true)).toBe(detectLanguageCode(en));
    expect(detectlang(en)).toBe("en");
    expect(detectTextLanguage(`  ${en}  `, "fr")).toEqual({ language: "en", certain: true });
    expect(detectTextLanguage("中abc", "en")).toEqual({ language: "zh-Hans", certain: true });
    expect(detectTextLanguage("中abcd", "en")).toEqual({ language: "en", certain: false });
  });
});
