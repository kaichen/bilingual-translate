// 轻量懒加载语言检测器：单趟 UTF-16 查表统计文字 + 逆序单趟整数编码三元组/无分支 CSR 稀疏打分。
// 三元组频率表精简自 franc-min（MIT License），Unicode 分类表与 20 项 Script 正则及 \p{L} 严格等价。

export type TrigramScript = "Latin" | "Cyrillic" | "Arabic";

const RAW_MODELS: Record<TrigramScript, Record<string, string>> = {
  "Latin": {
    "eng": "the| th| an|he |nd |ion|and| to|to |tio| of|on |of | in|al |ati|or |ght|igh|rig| ri|ne |ent|one|ll |is |as |ver|ed | be|e r|in |t t|all|eve|ht | or|ery|s t|ty | ev|e h|yon| ha|ryo|e a|be |his| fr|ng |d t|has| sh|ing| hi|sha| pr| co| re|hal|nal|y a|s a|n t|ce |men|ree|fre|e s|l b|nat|for|ts |nt |n a|ity|ry |her|nce|ect|d i| pe|pro|n o|cti| fo|e e|ly |es | no|ona|ny |any|er |re |f t|e o| de|s o| wi|ter|nte|e i|ons| en| ar|res|ers|y t|per|d f| a | on|ith|l a|e t|oci|soc|lit| as| se|dom|edo|eed|nti|s e|t o|oth|wit| di|equ|t a|ted|st |y o|int|e p| ma| so| na|l o|e c|ch |d a|enc|th |are|ns |ic | un",
    "fra": " de|es |de |ion|nt |tio|et |ne |on | et|ent|le |oit|e d| la|e p|la |it | à |t d|roi|dro| dr| le|té |e s|ati|te |re | to|s d|men|tou|e l|ns | pe| co|son|que| au| so|e a|onn|out| un| qu| sa| pr|ute|eme| l’|t à| a |e e|con|des| pa|ue |ers|e c| li|a d|per|ont|s e|t l|les|ts |tre|s l|ant| ou|cti|rso|ou |ce |ux |à l|nne|ons|ité|en |un | en|er |une|n d|sa |lle| in|nte|e t| se|lib|res|a l|ire| d’| re|é d|nat|iqu|ur |r l|t a|s s|aux|par|nal|a p|ans|dan|qui|t p| dé|pro|s p|air| ne| fo|ert|s a|nce|au |ui |ect|du |ond|ale|lit| po|san| ch|és | na|us |com|our|ali|tra| ce|al |e o|e n|rté|ber|ibe|tes|r d|e r",
    "deu": "en |er |der|ein| un|nd |und|ung|cht|ich| de|sch|ng | ge|ine|ech|gen|rec|che|ie | re|eit| au|ht |die| di| ha|ch | da|ver| zu|lic|t d|in |auf| ei| in| be|hen|nde|n d|uf |ede| ve|it |ten|n s|sei|at |jed| je| se|and|rei|s r|den|ter|ne |hat|t a|r h|zu |das|ode| od|as |es | an|fre|nge| we|n u|run| fr|ere|e u|lle|ner|nte|hei|ese| so|rde|wer|ige| al|ers|n g|hte|d d| st|n j|lei|all|n a|nen|ege|ent|bei|g d|erd|t u|ren|nsc|chu| gr|kei|ens|le |ben|aft|haf|cha|tli|ges|e s| si|men| vo|lun|em |r s|ion|te |len|gru|gun|tig|unt|uch|spr|n e|ft |ei |e f| wi| sc|r d|n n|geh|r g|dar|sta|erk| er|r e|sen|eic|gle| gl",
    "spa": " de|de |os | la| a |la | y |ón |ión|es |ere|rec|ien|o a|der|ció|cho|ech|en |a p|ent|a l|aci|el |na |ona|e d| co|as |da | to|al |ene| en|tod| pe|e l| el|ho |nte| su|per|a t|ad | ti|ers|tie| se|rso|son|e s| pr|o d|oda|te |cia|n d| es|dad|ida| in|ne |est|ion|cio|s d|con|a e| po|men| li|n e|nci|res|su |to |tra| re| lo|tad| na|los|a s| o |ia |que| pa|rá |pro| un|s y|ual|s e|lib|nac|do |ra |er |a d|ue | qu|e e|sta|nal|ar |nes|ica|a c|ser|or |ter|se |por|cci|io |del|l d|des|ado|les|one|a a|ndi| so| cu|s p|ale|s n|ame|par|ici|oci|una|ber|s t|rta|com| di|dos|e a|imi|o s|e c|ert|las|o p|ant|dic|nto| al",
    "por": "de | de| se|ão |os |to |em | e |do |o d| di|er |ito|eit|ser|ent|ção| a |dir|ire|rei|o s|ade|dad|uma|as |no |e d| to|nte| co|o t|tod| ou|men|que|s e|man| pr| in| qu|es | te|hum|odo|e a|da | hu|ano|te |al |tem|o e|s d|ida|m d| pe| re|o a|ou |r h|e s|cia|a e| li|o p| es|res| do| da| à |ual| em| su|açã|dos|a p|tra|est|ia |con|pro|ar |e p|is | na|rá |qua|a d| pa|com|ais|o c|ame|erá| po|uer|sta|ber|ter| o |ess|ra |e e|das|o à|nto|nal|o o|a c|ido|rda|erd| as|nci|sua|ona|des|ibe|lib|e t|ado|s n|ua |s t|ue | so|ica|ma |lqu|alq|tos|m s|a l|per|ada|oci|soc|cio|a n|par|aci|s a|pre|ont|m o|ura|a s| um|ion",
    "ita": " di|to | in|ion|la | de|di |re |e d|ne | e |zio|rit|a d|one|o d|ni |le |lla|itt|ess| al|iri|dir|tto|ent|ell|i i|del|ndi|ere|ind|o a| co|te |tà |ti |a s|uo |e e|gni|azi| pr|idu|ivi|duo|vid|div|ogn| og| es|i e| ha|all|ale|nte|e a|men|ser| su| ne|e l|za |i d|per|a p|ha | pe| un|con|no |sse|li |e i| o | so| li| la|pro|ia |o i|e p|o s|i s|in |ato|o h|na |e s|a l|e o|nza|ali|tti|o p|ta |so |ber|ibe|lib|o e|un | a | ri|ua |il | il|nto|pri|el | po|una|are|ame| qu|a c|ro |oni|nel|e n| ad|ual|gli|sua|ond| re|a a|i c|ri |o o|sta|ita|i o| le|ad |i a|ers|enz|ssi|à e|ità|gua|i p|e c|io | pa|ter|soc|nal|ona",
    "nld": "en |an |de | de| he|ing|cht| en|der|van| va|ng |een|et |ech| ge| ee|n e|rec| re|n v|n d|nde|ver| be|er |ede|den| op|het|n i| te|lij|gen|zij| zi|ht |ijk|eli| in|t o| ve|op |and|ten|ke |ijn|e v|jn |ied| on|eft| ie|sch|n z|n o|aan|ft |eid|te |oor| we|ond|eef|ere|hee|id |in |rde|n w|t r|aar|rij|ord|wor|ens|of | of|hei|n g| vr| vo| aa|r h|hte| wo|n h|al |nd |vri|e o|ren|le |or |n a|jke|lle|eni|n b|ij |e e|g v| st|ige|die|e g|men|nge|t h|e b| za|e s|om |t e|ati|wel|erk|sta|ers| al| om|n t|zal|dig| me|ste|voo|ter|gin|re |ege|ge |g e|bes|nat| na|eke|che|ig |gel|nie|nst|e a|nig|est|e w|erw|r d|end|ona",
    "pol": " pr|nie|pra| i |nia|ie |go |ani|raw|ia | po|ego| do|wie|iek|awo| ni|owi|ch |ek |do | ma|wo |a p|ści|ci |ej | cz| za| w |ych|ośc|rze|prz| ka|wa |eni| na| je|ażd|każ|ma |zło|czł|noś|o d|łow|y c|dy |żdy|i p|wol| lu|ny |oln| wy|stw| wo|ub |lub|lno|rod|k m|twa|dzi|na | sw|rzy|ają|ecz|czn|sta| sp|owa|o p|spo|i w|kie|a w|zys|obo|est|neg|ać |mi |cze|e w|nyc|nic|jak| ja|wsz| z |jeg|wan|ńst|o s|a i|awa|e p|yst|pos|pow| ró|o o|jąc|ony|nej|owo|dow|ów | ko|kol|aki|bez|rac|sze|iej| in|zen|pod|i i|ni | ro|cy |o w|zan|eńs|no |zne|a s|lwi|olw|ez |odn|rów|odz|o u|ne |i n|i k|czy| be|acj|wob|inn| ob|ówn|zie| ws",
    "tur": " ve| ha|ve |ir |ler|hak| he|her|in |lar|r h|bir|ya |er |ak |kkı|akk|eti| ka| bi|eya|an |eri|iye|yet|ara|ek | ol|de |vey|ın |ır |nda|arı|esi|ını|dır| ta|tle|e h|ası|etl|e k| va|ı v|sın|ile|ne |rke|erk|ard|ine| sa|ınd|ini|k h|kın|ama|le |tin|rdı|var|a v| me|e m|na |sin|ere|k v| şa| bu|lan|kes|dir|rin|dan| ma|kı |mak|şah|da | te|mek| ge|nı | hi|nin|en |n h| se|lik|rle|ana|lma|e a|ı h|r ş|ill|si | de|aya|zdi|izd|aiz|hai|ret|hiç|ına| iş|e b| ba|kla|et | hü|rın|n k|ola|nma|e t| ya|eme|riy|n v|e i|a h|li |mil|eli|ket|ik |kar|irl|hür|im |evl|mes|e d|ahs|ma |rak|ala|let|lle|un | ed|rri|ürr|bu | mi|i v",
    "vie": "ng |̣c |́c | qu|à | th|nh | ng|̣i |̀n |và| va| nh|uyê| ph|quy| ca|ền|yề|̀nh|̀i |̣t | ch|ó | tr|ngư|i n| gi|gươ|ời|ườ|́t | co|ượ| cu|ác|ự |ợc| kh| đư|đươ| tư|có| ha|ông|c t| đê|n t|i đ|ìn|̀u |cá|gia|́i |ọi|mọ| mo|ều|iệ|đề|u c|như|pha| ba| bi|ất|̉a |ủa|củ|hôn| đô|g t|́ q|̃ng| ti|tự|t c|̣n | la|n đ|n c|n n|hiê|ch |ay |hay| vi|ân | đi| na|bả| ho|do | do| tô| hi|ội|há|ị |nà|̀ t|ới|hân| mô|́p |àn|̣ d|́ch|̣p |̀o |ào|khô|́n |ột|mộ| hô|ia |ốc|c h|hữ|i v|g n|́ng|uố|quô|h t|ôn |ên |n v|nhâ|̣ t| bâ|i c|g v|̉ng|iế|c c|ật|thư|hư |ướ|̉n | vơ| cô|c đ| đo| sư|t t|ộc|ữn",
    "ind": "an |ang|ng | da|ak | pe|ata| se| ke| me|dan| di| be|ber|kan|ran|hak|per|yan| ya|nga|nya|gan| at|ara| ha|eng|asa|ora|men|n p|n k|erh|rha|n d|ya |ap |at |as |tan|n b|ala|a d| or|a s|san|tas|eti|uk |pen|g b|set|ntu|n y|tia|iap|k m|eba|aan| un|n s|tuk|k a|p o|am |lam| ma|unt| de|ter|bas|beb|dak|end|i d|pun|mem|tau|dal|ama|keb|aka|ika|n m| ba|di |ma | sa|den|au |nda|n h|eri| ti|ela|k d|un |n a|ebe|ana|ah |ra |ida|uka| te|al |ada|ri |ole|tid|ngg|lak|leh|dap|a p|dil|g d|ena|eh |gar|na |ert|apa|um |tu |atu|a m|sam|ila|har|n t|asi|ban|erl|t d|bat|uat|ta |lan|adi|h d|neg| ne|kum|mas|nan|pat|aha| in|l d"
  },
  "Cyrillic": {
    "rus": " пр| и |рав| на|пра|ств|го |ени|во |ове| ка|на |ть | по|ия |о н| об|ет | в |сво| св|аво|ани|ост|ого|ый |ажд|лов|т п| им|ния| че| со|ело|име| не|льн|ли |чел|каж|ест|век|ать|ова|или| ра|ек |й ч|дый|жды| до|ие |еет|мее|но | ил|ии |ся |его|обо|и п|ние|к и| бы|и с|и и|ми |бод|воб|ван| за|ой |ых |ом |лен|аци|енн|о с|о п|ьно|тва|тво|при|ног|аль|ако|ва |и н|сти|ных|то |бра|олж|дол|сто|и в|ным|ое | ег|нов|их |ель|тел|ти |нос|не |пол|раз| вс|и о| ли|и р|ыть|быт|вле|ред|ию |тор| ос|ься",
    "ukr": "на | пр|пра| і |рав| на| по|ня |ння| за|ого|ти |во |го | ко|аво| ма|люд|о н| не| лю|юди|ожн|кож|льн|жна|дин|ати|ає |их |ина|пов|сво| св|анн|є п|має|або|а л| бу|не |енн|бо | аб|а м|ови|ні | ви| ос|аці|вин| та|без|обо| ві| як|ере| до|і п|ува|о п|аль|них|ом |ми |іль|ног|та |ий |при|ою |ть |ста| об|ван|инн|ті |ост| у |ся |ват|бут|ист| мо|езп|ути|нов|пер|ії |и п|бод|воб|ств| в |о в|від| бе|ако|під|тис|кон|но |ва |нні|і с|а п|сті| сп|ний|ду |ьно|она| ін|дно|ним|ій |а з|ну |мож|її ",
    "bul": " на|на | пр|то | и |рав|да | да|пра|ств|ва |а с|а п|во |но |ите|та |о и|ени| за|не | не|а н| вс|ван|аво|ото|е н|о н|а и|ки |ие |те |ни |има| им|ли |или|ия | по|ове|ане|чов|ма | чо|и ч|а д|ние|и д|ест| ил|ани|век|все| об|ек |еки|сек|ава|тво|сво| св|вот|а в|и с|ост| ра|ова|а о|е и|ват|и н|е п|к и|а б| в |и п|лно|о д| се|раз|ето|ъде|бъд| бъ|при|ата| ко| тр| ос| съ|бод|обо|воб|ат |за |тел| е |аци|о с|де |о п|ен |бра|и в| от|се |ния|алн| де|его|нег| из|от |ран|ята|как|оди|е с|и и",
    "srp": " пр| и |рав|на |пра| на|ма | св|има|да |а п|во |ко |ти |аво| по|а и|ако|а с| за| у |о и| им|и п|ва |сва|вак| да|о н|е с|ост| ко|ња |ли |или|не |ом | не|а н| сл| ил|је | др|и с|но |кој|у с|ава| ра|ог |сло|ју |им |сти|бод|обо|лоб|ити|а о|ств|и у|а д|ни |јед|у п|при|едн| би|и и|а к|о д|ста|их |дру|а у| је|ања| ос| ни|нос|про|ају|и о| де| су|у и|се |ње |ја |ова|и д|циј| об|ује|ред|жав|е и|е п|а ј|дна| се| од|ве | ка|ени|ржа|држ|а з|авн|ења|аци|вој|ово|у у|м и|оја|вањ| из|ија|у з",
    "bel": " пр|пра| і |ава|на |рав| на| па|ны |ва |або|ць | аб|ае | ма|аве|анн|ацы|сва| св|е п|льн| ча|не |ння|ала|а н|ай |лав|чал| ко| ад| не|га |ожн|кож|век|ня | як|жны|ы ч|мае|а п|ага|бо |ек |а а|ца |цца| ў | за|ых |пав|а с|го |він|дна|бод|мі |ваб|ван|ам | вы| са| да|ста|аві|нне|асц|най|цыя|наг|ара|і н|к м|яго| яг|ьна|пры|аць|і п|одн|ств|ама|ных| бы|тва|дзе|аль| ра|ні |і с|і а|ыць|а б|енн|лен|ці |оўн|ым |рац|інн|іх | ас| та|то |нас|які| дз|чын|оль|і д|аво|ад | ні|сці|ымі|ным|быц|я п"
  },
  "Arabic": {
    "arb": " ال|ية |في | في|الح| أو|أو | وا|وال|حق |ة ا|لحق|الت|كل |الم|لكل| لك|لى |ق ف|ته |و ا|ة و|شخص|ة ل|ات |الأ|ي أ|ون | شخ|م ا|أي | أي|ان |أن |مة |ي ا|الا|لا |ها |اء | أن| عل|خص |ن ا| لل|د ا|من |فرد|ما |الع|ت ا|حري|على|ل ف|رد |ل ش| لا|رية| إل|ة أ|ا ا|ن ي| ول|ا ل|ا ي| فر| من|ة م|الق|جتم|ن أ|ق ا|الإ| حر|له |ه ل|اية|لك |ه ا| دو",
    "pes": " و | حق| با|ند |رد |دار| دا|که |هر | در| که|در | هر|ر ک|حق |د ه|از |یت | از|یا |کس |ود |ارد| یا| کس|ای |د و| بر| خو|ق د|باش|شد |د ک|ار |د ب| را|ه ب|ان |آزا| آز|را |اشد|ی و|ه ا|ین |ید |زاد|س ح|خود|ی ب| اس|ده |دی |ور |اید|ه د|ری |و ا|تما|ات | نم|ی ک|ادی|نه |رای|د ا| آن|است|ر ا|ر م| اج|مای|ون |قوق|حقو|و م| ان|انه| هم|وق ",
    "urd": "ور | او|اور|کے | کے| کی| کا|یں | حق|کی |کا | کو|ئے |ے ک|یا |سے |کو |شخص| شخ|نے | اس| ہے|میں|حق | ہو| می|خص |ے ا| جا|اس | سے| یا|ہر |ی ا| کر| ہر|ے۔ |سی |ہیں|ا ح|ص ک|وں |ے م| ان|ر ش|۔ ہ|ائے|زاد|آزا| آز|ام |ر ا|ق ہ|ادی|جائ|ں ک|ہے۔|م ک| کس|ا ج|ی ک|س ک|کسی| پر|ے گ|ہے |ار |ت ک|دی |پر |و ا| حا| جو| ہی|ان |ی ج|ری | نہ| مع|جو "
  }
};

const MAX_SAMPLE_LENGTH = 2048;
const MAX_DIFFERENCE = 300;
const SCRIPT_COUNT = 20;

// 顺序必须与既有 SCRIPT_RULES 严格一致（平局取先出现者）
// 0: jpn, 1: cmn, 2: kor, 3: Latin, 4: Cyrillic, 5: Arabic, 6..19: 其他文字
const SCRIPT_CODES = [
    "jpn", "cmn", "kor", "Latin", "Cyrillic", "Arabic",
    "tha", "ell", "ben", "hin", "tel", "tam", "guj", "kan",
    "mal", "mya", "pan", "amh", "sin", "jav",
];

// 刻意不包含 Hebrew，与既有 franc-min 行为保持一致（短希伯来语返回 und）。
// 紧凑 base36 运行段（由 V8 Unicode 属性导出）：
//   BMP_SL_PACKED: gap,len,tag（tag: 1..20=script&letter, 21=other letter, 33..52=script&non-letter）
const BMP_SL_PACKED = "1t,q,4;6,q,4;1b,1,4;a,1,l;4,1,4;5,n,4;1,v,4;1,ch,4;0,9,l;4,c,l;e,5,4;7,1,l;1,1,l;3l,4,8;0,1,l;0,1,14;0,2,8;2,4,8;1,1,8;4,1,14;1,1,8;1,3,8;1,1,8;1,k,8;1,1r,8;0,e,l;0,6,8;0,1,14;0,9,8;0,3m,5;0,3,11;2,3,11;0,4m,5;1,12,l;2,1,l;6,15,l;1z,r,l;4,4,l;d,5,12;1,6,12;1,e,12;1,3,12;1,w,6;0,1,l;0,a,6;b,o,12;0,2,6;1,2r,6;0,1,12;0,1,6;0,7,12;1,7,12;0,2,6;0,7,12;0,2,6;0,a,12;0,3,6;0,2,12;0,1,6;g,1,l;1,u,l;t,3,l;0,1c,6;0,12,l;b,1,l;o,x,l;9,2,l;4,1,l;5,m,l;4,1,l;9,1,l;3,1,l;n,p,l;7,b,l;5,o,6;0,1,12;0,7,6;0,2,12;5,9,12;0,16,6;0,o,12;1,t,12;0,4,16;0,1i,a;0,3,16;0,1,a;0,i,16;0,1,a;4,3,16;0,a,a;0,2,16;2,b,16;0,f,a;0,1,9;0,3,15;1,8,9;2,2,9;2,m,9;1,7,9;1,1,9;3,4,9;2,1,15;0,1,9;0,7,15;2,2,15;2,3,15;0,1,9;8,1,15;4,2,9;1,3,9;0,2,15;2,a,15;0,2,9;0,a,15;0,1,9;0,2,15;2,3,1d;1,6,h;4,2,h;2,m,h;1,7,h;1,2,h;1,2,h;1,2,h;2,1,1d;1,5,1d;4,2,1d;2,3,1d;3,1,1d;7,4,h;1,1,h;7,c,1d;0,3,h;0,2,1d;a,3,19;1,9,d;1,3,d;1,m,d;1,7,d;1,2,d;1,5,d;2,1,19;0,1,d;0,8,19;1,3,19;1,3,19;2,1,d;f,2,d;0,2,19;2,c,19;7,1,d;0,6,19;5,8,l;2,2,l;2,m,l;1,7,l;1,2,l;1,5,l;3,1,l;u,2,l;1,3,l;f,1,l;g,1,18;0,1,c;1,6,c;3,3,c;1,4,c;3,2,c;1,1,c;1,2,c;3,2,c;3,3,c;3,c,c;4,5,18;3,3,18;1,4,18;2,1,c;6,1,18;e,l,18;5,5,17;0,8,b;1,3,b;1,n,b;1,g,b;2,1,17;0,1,b;0,7,17;1,3,17;1,4,17;7,2,17;1,3,b;1,2,b;2,2,b;0,2,17;2,a,17;7,9,17;0,1,e;0,4,1a;0,8,e;1,3,e;1,n,e;1,a,e;1,5,e;2,1,1a;0,1,e;0,7,1a;1,3,1a;1,4,1a;7,2,1a;5,3,e;1,2,e;0,2,1a;2,a,1a;1,2,e;0,1,1a;c,4,1b;0,9,f;1,3,f;1,15,f;0,2,1b;0,1,f;0,7,1b;1,3,1b;1,4,1b;0,1,f;0,1,1b;4,3,f;0,8,1b;0,3,f;0,2,1b;2,k,1b;0,6,f;1,3,1f;1,i,j;3,o,j;1,9,j;1,1,j;2,7,j;3,1,1f;4,6,1f;1,1,1f;1,8,1f;6,a,1f;2,3,1f;c,1c,7;0,1,13;0,2,7;0,7,13;5,7,7;0,l,13;11,2,l;1,1,l;1,5,l;1,o,l;1,1,l;1,a,l;1,2,l;9,1,l;2,5,l;1,1,l;l,4,l;w,1,l;1r,8,l;1,10,l;r,5,l;37,17,g;0,k,1c;0,1,g;0,g,1c;0,6,g;0,4,1c;0,4,g;0,3,1c;0,1,g;0,3,1c;0,2,g;0,7,1c;0,3,g;0,4,1c;0,d,g;0,c,1c;0,1,g;0,h,1c;0,12,l;1,1,l;5,1,l;2,17,l;1,4,l;0,74,3;0,21,i;1,4,i;2,7,i;1,1,i;1,4,i;2,15,i;1,4,i;2,x,i;1,4,i;2,7,i;1,1,i;1,4,i;2,f,i;1,1l,i;1,4,i;2,1v,i;2,w,1e;3,g,i;0,a,1e;6,2e,l;2,6,l;3,h8,l;2,h,l;1,q,l;5,23,l;6,8,l;7,i,l;d,j,l;e,i,l;e,d,l;1,3,l;f,1g,l;z,1,l;4,1,l;1v,2h,l;7,5,l;2,y,l;1,1,l;5,1y,l;a,v,l;1d,u,l;2,5,l;b,18,l;4,q,l;1i,n,l;9,1h,l;2a,1,l;2l,1b,l;h,8,l;1i,u,l;d,2,l;a,18,l;q,10,l;15,3,l;a,10,l;2,b,5;5,17,l;2,3,l;15,4,l;1,6,l;1,2,l;3,1,l;5,12,4;0,5,8;0,1,5;0,1d,4;0,5,8;0,4,4;0,5,8;0,d,4;0,1,5;0,1y,4;0,1,8;1s,74,4;0,m,8;2,6,8;2,12,8;2,6,8;2,8,8;1,1,8;1,1,8;1,1,8;1,v,8;2,1h,8;1,7,8;0,1,14;0,1,8;0,3,14;0,3,8;1,7,8;0,3,14;0,4,8;2,6,8;1,3,14;0,d,8;0,3,14;2,3,8;1,7,8;0,2,14;36,1,4;d,1,4;g,d,4;2t,1,l;4,1,l;2,a,l;1,1,l;3,5,l;6,1,l;1,1,8;1,1,l;1,2,4;0,2,l;1,3,l;0,1,4;0,7,l;2,4,l;5,5,l;4,1,4;h,z,10;0,2,4;0,4,10;22f,2o,l;0,w,4;0,2t,l;6,4,l;3,2,l;c,12,l;1,1,l;5,1,l;2,1k,l;7,1,l;g,n,i;9,7,i;1,7,i;1,7,i;1,7,i;1,7,i;1,7,i;1,7,i;1,7,i;1,w,11;1b,1,l;28,q,y;1,2h,y;c,5y,y;1b,1,2;0,1,l;0,1,y;p,9,y;4,2,z;1,5,l;2,3,y;0,1,2;0,1,l;4,2e,1;6,3,1;1,2i,1;1,1,l;0,3,1;5,17,l;1,2m,3;h,w,l;1c,g,1;0,v,z;1t,v,z;29,1b,x;1,2g,x;4o,534,2;1s,g74,2;0,wd,l;1v,1a,l;2,7h,l;3,g,l;a,2,l;k,1b,5;0,g,11;0,v,5;0,2,11;0,1y,l;1d,9,l;2,2u,4;0,1,l;2,2a,4;k,f,4;0,2,l;1,3,l;1,4,l;1,n,l;t,1g,l;e,1e,l;18,i,16;0,6,a;0,3,16;0,1,a;0,1,16;0,2,a;0,1,16;a,s,l;a,n,l;p,t,3;3,4,1g;0,1b,k;0,r,1g;1,1,l;0,a,1g;4,2,1g;0,5,g;0,1,1c;0,a,g;0,a,1c;0,5,g;1,15,l;n,3,l;1,8,l;k,n,g;0,3,1c;0,1,g;0,3,1c;0,2,g;0,1c,l;1,1,l;3,2,l;2,5,l;2,1,l;1,1,l;o,3,l;2,b,l;7,3,l;c,6,i;2,6,i;2,6,i;9,7,i;1,7,i;1,17,4;1,9,4;0,1,8;0,4,4;6,37,l;t,8mc,3;c,n,3;4,1d,3;6is,a6,2;2,2y,2;12,7,4;c,5,l;5,1,l;1,a,l;1,d,l;1,5,l;1,1,l;1,2,l;1,2,l;1,a,l;0,2q,6;0,x,12;0,a3,6;2,g,12;0,1s,6;0,2,12;0,1i,6;0,8,12;w,c,6;0,4,12;1a,2,11;1s,5,6;1,3r,6;10,q,4;6,q,4;b,a,1;0,1,l;0,19,1;0,2,l;0,v,3;3,6,3;2,6,3;2,6,3;2,3,3";
const BMP_LOWER_PACKED = "5c,n,w;o,7,w;14,-o,1;1e,-3,1;7,-8,1;h,-n,1;1a,1,-3d;1,-3,1;8,1,5u;1,-2,1;4,1,5q;1,1,1;2,2,5p;2,1,1;3,1,27;1,1,5m;1,1,5n;1,1,1;2,1,5p;1,1,5r;2,1,5v;1,1,5t;1,1,1;4,1,5v;1,1,5x;2,1,5y;1,-3,1;6,1,62;1,1,1;2,1,62;3,1,1;2,1,62;1,1,1;2,2,61;2,-2,1;4,1,63;1,1,1;4,1,1;8,1,2;1,1,1;2,1,2;1,1,1;2,1,2;1,-9,1;j,-9,1;j,1,2;1,-2,1;4,1,-2p;1,1,-1k;1,-k,1;14,1,-3m;2,-9,1;o,1,8bv;1,1,1;2,1,-4j;1,1,8bs;3,1,1;2,1,-5f;1,1,1x;1,1,1z;1,-5,1;8a,-2,1;6,1,1;9,1,38;7,1,12;2,3,11;4,1,1s;2,2,1r;3,h,w;j,8,w;17,1,8;9,-c,1;s,1,-1o;3,1,1;2,1,-7;1,1,1;3,3,-3m;3,g,28;g,w,w;28,-h,1;16,-r,1;1i,1,f;1,-7,1;f,-1c,1;2p,12,1c;29b,12,5ls;13,1,5ls;6,1,5ls;k3,28,tzk;28,6,8;1p5,1,1;7,17,-2bk;19,3,-2bk;8z,-23,1;4e,1,-5vj;2,-1c,1;2w,8,-8;g,6,-8;g,8,-8;g,8,-8;g,6,-8;h,-4,-8;f,8,-8;w,8,-8;g,8,-8;g,8,-8;g,2,-8;2,2,-22;2,1,-9;c,4,-2e;4,1,-9;c,2,-8;2,2,-2s;e,2,-8;2,2,-34;2,1,-7;c,2,-3k;2,2,-3i;2,1,-9;8a,1,-5st;4,1,-6gv;1,1,-6di;7,1,s;1a,g,g;z,1,1;mr,q,q;1fu,1c,1c;2o,1,1;2,1,-8af;1,1,-2xy;1,1,-89z;3,-3,1;6,1,-8bg;1,1,-8al;1,1,-8bj;1,1,-8bi;2,1,1;3,1,1;9,2,-8cf;2,-1e,1;2z,-2,1;7,1,1;nym,-n,1;1s,-e,1;4i,-7,1;g,-v,1;1z,-2,1;4,1,-r9g;1,-5,1;d,1,1;2,1,-wmg;3,-2,1;6,-a,1;k,1,-wn8;1,1,-wnj;1,1,-wnf;1,1,-wn5;1,1,-wn8;2,1,-wlu;1,1,-wmi;1,1,-wlx;1,1,ps;1,-8,1;g,1,-1c;1,1,-wn7;1,1,-raw;1,-2,1;4,1,-wo7;1,-8,1;g,1,-wu9;p,1,1;h7w,q,w";
const NON_BMP_SL_PACKED = "1ekg,c,l;1,q,l;1,j,l;1,2,l;1,f,l;2,e,l;y,3f,l;1x,27,14;h,1,14;67,t,l;3,1d,l;1b,w,l;d,k,l;1,8,l;6,12,l;a,u,l;2,10,l;4,8,l;1c,4e,l;i,10,l;4,10,l;4,14,l;8,1g,l;c,b,l;1,f,l;1,7,l;1,2,l;1,b,l;1,f,l;1,7,l;1,2,l;3,1g,l;c,8n,l;9,m,l;a,8,l;o,6,4;1,16,4;1,9,4;1x,6,l;2,1,l;1,18,l;1,2,l;3,1,l;2,n,l;a,n,l;9,v,l;1t,j,l;1,2,l;a,m,l;a,q,l;6,q,l;12,1k,l;6,2,l;1s,1,l;f,4,l;1,3,l;1,t,l;16,t,l;3,t,l;z,8,l;1,s,l;r,1i,l;a,m,l;a,j,l;d,i,l;32,21,l;1j,1f,l;d,1f,l;d,10,l;12,s,l;9,n,l;62,v,12;1,16,l;6,2,l;g,6,6;8,9,12;x,6,12;0,t,l;a,1,l;8,m,l;16,i,l;1a,l,l;r,n,l;c,1h,l;1l,2,l;2,1,l;d,19,l;w,p,l;q,10,l;t,1,l;2,1,l;8,z,l;3,1,l;c,1c,l;e,4,l;l,1,l;1,1,l;4,k,1f;b,i,l;1,p,l;j,2,l;1r,7,l;1,1,l;1,4,l;1,f,l;1,a,l;7,1b,l;12,8,l;2,2,l;2,m,l;1,7,l;1,2,l;1,5,l;3,1,l;i,1,l;c,5,l;u,a,l;1,1,l;2,1,l;1,12,l;1,1,l;p,1,l;1,1,l;18,1h,l;i,4,l;k,3,l;u,1c,l;k,2,l;1,1,l;54,1b,l;15,4,l;10,1c,l;k,1,l;1n,17,l;d,1,l;n,k,1c;s,r,l;11,7,l;55,18,l;38,1s,l;v,8,l;2,1,l;2,8,l;1,2,l;1,o,l;f,1,l;1,1,l;2m,8,l;2,13,l;g,1,l;1,1,l;s,1,l;a,14,l;7,1,l;l,1,l;b,1a,l;j,1,l;i,21,l;7,a,16;52,x,l;v,9,l;1,11,l;h,1,l;1d,u,l;34,7,l;1,2,l;1,12,l;l,1,l;p,6,l;1,2,l;1,w,l;e,1,l;n,18,l;78,j,l;f,1,l;1,d,l;1,y,l;3g,1,l;f,1e,18;d,1,18;0,pm,l;6e,5g,l;218,2p,l;f,ts,l;h,6,l;p,32z,l;5,g7,l;5a1,u,l;1cy,ft,l;7,v,l;h,27,l;h,u,l;i,1c,l;g,4,l;v,l,l;5,j,l;c0,19,l;5v,1s,l;w,p,l;2,p,l;18,23,l;5,1,l;1u,d,l;1s,2,l;0,1,y;0,1,2;c,2,y;0,2,2;0,3,y;9,5p2,l;15,w,l;2p,37,l;6pp,4,1;1,7,1;1,2,1;1,83,1;f,1,1;t,3,1;2,1,1;e,4,1;8,b0,l;1s4,2z,l;5,d,l;3,9,l;7,a,l;486,1y,14;ca,2d,l;1,1z,l;1,2,l;2,1,l;2,2,l;2,4,l;1,c,l;1,1,l;1,7,l;1,1t,l;1,4,l;2,8,l;1,7,l;1,s,l;1,4,l;1,5,l;1,1,l;3,7,l;1,9g,l;2,p,l;1,p,l;1,v,l;1,p,l;1,v,l;1,p,l;1,v,l;1,p,l;1,v,l;1,p,l;1,8,l;1f8,v,4;6,6,4;79,1q,5;x,1,11;34,19,l;a,7,l;g,1,l;8x,u,l;i,18,l;dg,s,l;6c,u,l;2,1,l;5r,v,l;1,3,l;1,2,l;1,7,l;2,5,l;9,2,l;68,7,i;1,4,i;1,2,i;1,f,i;1,5h,l;1n,1w,l;7,1,l;xg,4,6;1,r,6;1,2,6;1,1,6;2,1,6;1,a,6;1,4,6;1,1,6;1,1,6;6,1,6;4,1,6;1,1,6;1,1,6;1,3,6;1,2,6;1,1,6;2,1,6;1,1,6;1,1,6;1,1,6;1,1,6;1,2,6;1,1,6;2,4,6;1,7,6;1,4,6;1,4,6;1,1,6;1,a,6;1,h,6;5,3,6;1,5,6;1,h,6;1g,2,12;lq,1,x;2rj,wyo,2;w,3dq,2;2,4ge,2;2,5rl,2;f,ha,2;1wi,f2,2;15u,3t7,2;5,6ju,2";

// 非 ASCII \s 码点集合（JS 正则 \s 语义，仅 19 项）
const NON_ASCII_WHITESPACE = [
    0xA0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
    0x2007, 0x2008, 0x2009, 0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF,
];

// ASCII 快速查表：0=无, 4=Latin字母（用于热路径跳过 BMP 大表）
const ASCII_SCRIPT_TAG = new Uint8Array(128);
for (let c = 0x41; c <= 0x5A; c++) ASCII_SCRIPT_TAG[c] = 4;
for (let c = 0x61; c <= 0x7A; c++) ASCII_SCRIPT_TAG[c] = 4;

let bmpTag: Uint8Array | null = null;
let bmpLower: Uint16Array | null = null;
let nonBmpStart: Int32Array | null = null;
let nonBmpEnd: Int32Array | null = null;
let nonBmpTag: Uint8Array | null = null;

function ensureTables(): void {
    if (bmpTag !== null) return;
    const tag = new Uint8Array(65536);
    let pos = 0;
    const slParts = BMP_SL_PACKED.split(";");
    for (let i = 0; i < slParts.length; i++) {
        const p = slParts[i].split(",");
        pos += parseInt(p[0], 36);
        const len = parseInt(p[1], 36);
        const t = parseInt(p[2], 36);
        tag.fill(t, pos, pos + len);
        pos += len;
    }
    // 标记 clean 分隔符 bit 7 (0x80): [\u0021-\u0040\u005B-\u0060\u007B-\u007E\s]
    for (let c = 0x09; c <= 0x0D; c++) tag[c] |= 0x80;
    tag[0x20] |= 0x80;
    for (let c = 0x21; c <= 0x40; c++) tag[c] |= 0x80;
    for (let c = 0x5B; c <= 0x60; c++) tag[c] |= 0x80;
    for (let c = 0x7B; c <= 0x7E; c++) tag[c] |= 0x80;
    for (let i = 0; i < NON_ASCII_WHITESPACE.length; i++) tag[NON_ASCII_WHITESPACE[i]] |= 0x80;

    const lower = new Uint16Array(65536);
    for (let i = 0; i < 65536; i++) lower[i] = i;
    for (let c = 0x41; c <= 0x5A; c++) lower[c] = c + 32;
    pos = 0;
    const lowParts = BMP_LOWER_PACKED.split(";");
    for (let i = 0; i < lowParts.length; i++) {
        const p = lowParts[i].split(",");
        pos += parseInt(p[0], 36);
        const rawCount = parseInt(p[1], 36);
        const step = rawCount < 0 ? 2 : 1;
        const count = rawCount < 0 ? -rawCount : rawCount;
        const delta = parseInt(p[2], 36);
        for (let k = 0; k < count; k++) {
            const cp = pos + k * step;
            lower[cp] = cp + delta;
        }
    }
    // 哨兵 0xFFFF：需要完整 JS toLowerCase() 语义（1-to-many İ 或上下文敏感希腊 Σ）
    lower[0x0130] = 0xFFFF;
    lower[0x03A3] = 0xFFFF;

    const nbParts = NON_BMP_SL_PACKED.split(";");
    const nbS = new Int32Array(nbParts.length);
    const nbE = new Int32Array(nbParts.length);
    const nbT = new Uint8Array(nbParts.length);
    pos = 0;
    for (let i = 0; i < nbParts.length; i++) {
        const p = nbParts[i].split(",");
        pos += parseInt(p[0], 36);
        const len = parseInt(p[1], 36);
        nbS[i] = pos;
        nbE[i] = pos + len - 1;
        nbT[i] = parseInt(p[2], 36);
        pos += len;
    }

    bmpTag = tag;
    bmpLower = lower;
    nonBmpStart = nbS;
    nonBmpEnd = nbE;
    nonBmpTag = nbT;
}

function lookupNonBmpTag(cp: number): number {
    const starts = nonBmpStart!;
    const ends = nonBmpEnd!;
    const tags = nonBmpTag!;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (cp < starts[mid]) hi = mid - 1;
        else if (cp > ends[mid]) lo = mid + 1;
        else return tags[mid];
    }
    return 0;
}

// 极罕见的 307 个有小写的补充平面码点区间，命中时回退 JS 原生 toLowerCase()
function isNonBmpLower(cp: number): boolean {
    if (cp < 0x10400 || cp > 0x1E921) return false;
    return (cp <= 0x10427)
        || (cp >= 0x104B0 && cp <= 0x104D3)
        || (cp >= 0x10570 && cp <= 0x1057A)
        || (cp >= 0x1057C && cp <= 0x1058A)
        || (cp >= 0x1058C && cp <= 0x10592)
        || (cp >= 0x10594 && cp <= 0x10595)
        || (cp >= 0x10C80 && cp <= 0x10CB2)
        || (cp >= 0x10D50 && cp <= 0x10D65)
        || (cp >= 0x118A0 && cp <= 0x118BF)
        || (cp >= 0x16E40 && cp <= 0x16E5F)
        || (cp >= 0x16EA0 && cp <= 0x16EB8)
        || (cp >= 0x1E900);
}

// 单趟判断是否存在任意 Unicode 字母（与 /\p{L}/u.test(text) 严格等价）
export function hasLetter(text: string): boolean {
    const len = text.length;
    if (len === 0) return false;
    const ascii = ASCII_SCRIPT_TAG;
    for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
            if (ascii[c]) return true;
            continue;
        }
        ensureTables();
        if ((c & 0xFC00) === 0xD800 && i + 1 < len) {
            const c2 = text.charCodeAt(i + 1);
            if ((c2 & 0xFC00) === 0xDC00) {
                const cp = ((c - 0xD800) << 10) + (c2 - 0xDC00) + 0x10000;
                i++;
                const t = lookupNonBmpTag(cp);
                if (t !== 0 && t <= 21) return true;
                continue;
            }
        }
        const t = bmpTag![c] & 0x3F;
        if (t !== 0 && t <= 21) return true;
    }
    return false;
}

// 供 common.ts detectTextLanguage 复用的零分配统计缓冲区：
// [0]=kana, [1]=han, [2]=hangul, [3]=cyrillic, [4]=latin, [5]=other, [6]=isAsciiOnly(0|1)
export const commonScriptCounts = new Int32Array(7);

// 单趟统计假名/汉字/韩文/西里尔/拉丁/其他字母，与既有 RE_SCRIPTS 正则严格等价，返回总字母数。
export function scanCommonScripts(text: string): number {
    const ascii = ASCII_SCRIPT_TAG;
    let tags: Uint8Array | null = bmpTag;
    const out = commonScriptCounts;
    let kana = 0, han = 0, hangul = 0, cyrillic = 0, latin = 0, other = 0;
    let isAscii = 1;
    const len = text.length;
    for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
            if (ascii[c]) latin++;
            continue;
        }
        isAscii = 0;
        if (tags === null) {
            ensureTables();
            tags = bmpTag!;
        }
        let t: number;
        if ((c & 0xFC00) === 0xD800 && i + 1 < len) {
            const c2 = text.charCodeAt(i + 1);
            if ((c2 & 0xFC00) === 0xDC00) {
                const cp = ((c - 0xD800) << 10) + (c2 - 0xDC00) + 0x10000;
                i++;
                t = lookupNonBmpTag(cp);
            } else {
                continue;
            }
        } else {
            t = tags[c] & 0x3F;
        }
        if (t === 0) continue;
        const id = t & 0x1F;
        if (id <= 5) {
            if (id === 4) latin++;
            else if (id === 2) han++;
            else if (id === 1) kana++;
            else if (id === 5) cyrillic++;
            else hangul++;
        } else if (t <= 21) {
            other++;
        }
    }
    out[0] = kana;
    out[1] = han;
    out[2] = hangul;
    out[3] = cyrillic;
    out[4] = latin;
    out[5] = other;
    out[6] = isAscii;
    return kana + han + hangul + cyrillic + latin + other;
}

// ---------- 三元组直接表 / 18-bit 哈希表 + 无分支打包 CSR 稀疏打分 ----------

interface CompiledModel {
    langCodes: string[];
    langCount: number;
    charSym: Uint8Array;
    asciiSym: Uint8Array;
    // 18-bit key -> (entryStart << 4) | entryCount 静态开放寻址表（0=未命中）
    htMask: number;
    htKey: Int32Array;
    htEP: Uint16Array;
    // Latin 专用 15-bit 直接表 (0=' ', 1..26='a'..'z')，零哈希查询
    asciiEP: Uint16Array | null;
    // 打包 CSR：(lang << 8) | rank（单次 Uint16 读取替代两次数组访问）
    entryLR: Uint16Array;
}

const compiledModels: Partial<Record<TrigramScript, CompiledModel>> = {};

function compileScriptModel(script: TrigramScript): CompiledModel {
    const cached = compiledModels[script];
    if (cached) return cached;
    ensureTables();
    const tags = bmpTag!;
    const raw = RAW_MODELS[script];
    const langCodes = Object.keys(raw);
    const langCount = langCodes.length;

    const charToSym = new Map<number, number>();
    charToSym.set(0x20, 0);
    // Latin 固定 1..26 为 'a'..'z'，确保 15-bit 直接表无碰撞覆盖纯 ASCII 拉丁文本
    if (script === "Latin") {
        for (let c = 0x61; c <= 0x7A; c++) charToSym.set(c, c - 0x60);
    }

    const gramToId = new Map<string, number>();
    const gramKeyToId = new Map<number, number>();
    const gramLists: Array<Array<[number, number]>> = [];
    let totalEntries = 0;

    for (let langIdx = 0; langIdx < langCount; langIdx++) {
        const list = raw[langCodes[langIdx]].split("|");
        const langRanks = new Map<string, number>();
        for (let r = 0; r < list.length; r++) langRanks.set(list[r], r);
        for (const [gram, r] of langRanks) {
            for (let j = 0; j < 3; j++) {
                const cc = gram.charCodeAt(j);
                if (!charToSym.has(cc)) charToSym.set(cc, charToSym.size);
            }
            let id = gramToId.get(gram);
            if (id === undefined) {
                id = gramLists.length;
                gramToId.set(gram, id);
                const key = charToSym.get(gram.charCodeAt(0))!
                    | (charToSym.get(gram.charCodeAt(1))! << 6)
                    | (charToSym.get(gram.charCodeAt(2))! << 12);
                gramKeyToId.set(key, id);
                gramLists.push([]);
            }
            gramLists[id].push([langIdx, r]);
            totalEntries++;
        }
    }

    const charSym = new Uint8Array(65536);
    const lower = bmpLower!;
    for (let c = 0; c < 65536; c++) {
        if (tags[c] & 0x80) {
            charSym[c] = 0;
        } else {
            const lo = lower[c];
            if (lo === 0xFFFF) {
                charSym[c] = 254;
            } else {
                const s = charToSym.get(lo);
                charSym[c] = s !== undefined ? s : 255;
            }
        }
    }
    const asciiSym = charSym.subarray(0, 128);

    const uniqueGrams = gramLists.length;
    const entryStart = new Uint16Array(uniqueGrams);
    const entryCnt = new Uint8Array(uniqueGrams);
    const entryLR = new Uint16Array(totalEntries);
    let cursor = 0;
    for (let id = 0; id < uniqueGrams; id++) {
        entryStart[id] = cursor;
        const pairs = gramLists[id];
        entryCnt[id] = pairs.length;
        for (let k = 0; k < pairs.length; k++) {
            entryLR[cursor++] = (pairs[k][0] << 8) | pairs[k][1];
        }
    }

    let htSize = 16;
    while (htSize < uniqueGrams * 2) htSize <<= 1;
    const htMask = htSize - 1;
    const htKey = new Int32Array(htSize).fill(-1);
    const htEP = new Uint16Array(htSize);
    for (const [key, id] of gramKeyToId) {
        let h = (Math.imul(key, 0x9E3779B1) >>> 16) & htMask;
        while (htKey[h] !== -1) h = (h + 1) & htMask;
        htKey[h] = key;
        htEP[h] = (entryStart[id] << 4) | entryCnt[id];
    }

    let asciiEP: Uint16Array | null = null;
    if (script === "Latin") {
        asciiEP = new Uint16Array(32768);
        for (const [gram, id] of gramToId) {
            const c0 = gram.charCodeAt(0);
            const c1 = gram.charCodeAt(1);
            const c2 = gram.charCodeAt(2);
            if (c0 < 128 && c1 < 128 && c2 < 128) {
                const s0 = asciiSym[c0];
                const s1 = asciiSym[c1];
                const s2 = asciiSym[c2];
                if (s0 < 27 && s1 < 27 && s2 < 27) {
                    asciiEP[s0 | (s1 << 5) | (s2 << 10)] = (entryStart[id] << 4) | entryCnt[id];
                }
            }
        }
    }

    const model: CompiledModel = {
        langCodes,
        langCount,
        charSym,
        asciiSym,
        htMask,
        htKey,
        htEP,
        asciiEP,
        entryLR,
    };
    compiledModels[script] = model;
    return model;
}

function lookupEP18(key: number, m: CompiledModel): number {
    const mask = m.htMask;
    const keys = m.htKey;
    const eps = m.htEP;
    let h = (Math.imul(key, 0x9E3779B1) >>> 16) & mask;
    while (true) {
        const k = keys[h];
        if (k === key) return eps[h];
        if (k === -1) return 0;
        h = (h + 1) & mask;
    }
}

// 复用模块级缓冲区（零 GC 分配）
const scriptCounts = new Int32Array(SCRIPT_COUNT);
// Latin 15-bit 直接计数表（0..27482），使用脏槽位清零，比 generation 方案更紧凑、L1 更友好
const directCnt = new Uint16Array(32768);
const orderKey = new Int32Array(MAX_SAMPLE_LENGTH + 2);
// 通用 18-bit 开放寻址哈希表（用于 Cyrillic/Arabic 及含重音符的 Latin 三元组）
const HT_SIZE = 4096;
const HT_MASK = HT_SIZE - 1;
const htGen = new Uint32Array(HT_SIZE);
const htKeyCnt = new Uint32Array(HT_SIZE);
let tableGen = 0;
// 未知字符（非模型字符）三元组开放寻址表（无 JS Map 分配）
const OV_SIZE = 4096;
const OV_MASK = OV_SIZE - 1;
const ovGen = new Uint32Array(OV_SIZE);
const ovHi = new Int32Array(OV_SIZE);
const ovLo = new Uint16Array(OV_SIZE);
const ovCnt = new Uint16Array(OV_SIZE);
let overflowGen = 0;

const freqCounts = new Uint16Array(MAX_SAMPLE_LENGTH + 2);
const freqOffset = new Uint16Array(MAX_SAMPLE_LENGTH + 2);
const langScores = new Int32Array(11);

// 槽位编码：
//   0..32767       -> directCnt[slot] (Latin 15-bit key)
//   0x20000000 | h -> htKeyCnt[h] (18-bit key 哈希表)
//   0x40000000 | h -> ovCnt[h] (未知字符 48-bit 开放寻址表，仅占位排名不参与打分)
const TAG_HT = 0x20000000;
const TAG_OV = 0x40000000;

function recordHT(key: number, unique: number): number {
    const g = tableGen;
    const gens = htGen;
    const kc = htKeyCnt;
    let h = (Math.imul(key, 0x9E3779B1) >>> 20);
    while (gens[h] === g && (kc[h] >>> 14) !== key) h = (h + 1) & HT_MASK;
    if (gens[h] !== g) {
        gens[h] = g;
        kc[h] = (key << 14) | 1;
        orderKey[unique] = TAG_HT | h;
        return unique + 1;
    }
    kc[h]++;
    return unique;
}

function recordOV(c0: number, c1: number, c2: number, unique: number): number {
    const g = overflowGen;
    const gens = ovGen;
    const hiArr = ovHi;
    const loArr = ovLo;
    const hi = (c0 << 16) | c1;
    let h = ((Math.imul(hi, 0x9E3779B1) ^ Math.imul(c2, 0x85EBCA77)) >>> 20);
    while (gens[h] === g && (hiArr[h] !== hi || loArr[h] !== c2)) h = (h + 1) & OV_MASK;
    if (gens[h] !== g) {
        gens[h] = g;
        hiArr[h] = hi;
        loArr[h] = c2;
        ovCnt[h] = 1;
        orderKey[unique] = TAG_OV | h;
        return unique + 1;
    }
    ovCnt[h]++;
    return unique;
}

const RE_CLEAN_SEP = /[\u0021-\u0040\u005B-\u0060\u007B-\u007E\s]+/g;

function clearDirectSlots(unique: number): void {
    const dCnt = directCnt;
    const order = orderKey;
    for (let i = 0; i < unique; i++) {
        const slot = order[i];
        if (slot < TAG_HT) dCnt[slot] = 0;
    }
}

function scoreFallback(text: string, len: number, model: CompiledModel): string {
    const cleaned = text.slice(0, len).replace(RE_CLEAN_SEP, " ").trim().toLowerCase();
    if (!cleaned) return "und";
    const padded = ` ${cleaned} `;
    const counts = new Map<string, number>();
    for (let i = padded.length - 3; i >= 0; i--) {
        const gram = padded.slice(i, i + 3);
        counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    const charSym = model.charSym;
    const langCount = model.langCount;
    const entryLR = model.entryLR;
    for (let l = 0; l < langCount; l++) langScores[l] = 0;
    for (let r = 0; r < sorted.length; r++) {
        const g = sorted[r][0];
        const s0 = charSym[g.charCodeAt(0)];
        const s1 = charSym[g.charCodeAt(1)];
        const s2 = charSym[g.charCodeAt(2)];
        if (s0 < 64 && s1 < 64 && s2 < 64) {
            const ep = lookupEP18(s0 | (s1 << 6) | (s2 << 12), model);
            if (ep !== 0) {
                const start = ep >>> 4;
                const end = start + (ep & 0xF);
                for (let k = start; k < end; k++) {
                    const lr = entryLR[k];
                    const diff = r - (lr & 0xFF);
                    const m = diff >> 31;
                    langScores[lr >>> 8] += ((diff ^ m) - m) - MAX_DIFFERENCE;
                }
            }
        }
    }
    let bestIdx = 0;
    let bestScore = langScores[0];
    for (let l = 1; l < langCount; l++) {
        if (langScores[l] < bestScore) {
            bestScore = langScores[l];
            bestIdx = l;
        }
    }
    return model.langCodes[bestIdx];
}

// 纯 ASCII Latin 极速路径：零哈希、零代理对检查、无分支绝对值 + 打包 entryLR
function classifyLatinAscii(text: string, len: number): string {
    const model = compileScriptModel("Latin");
    const asciiSym = model.asciiSym;
    const asciiEP = model.asciiEP!;
    const entryLR = model.entryLR;
    const dCnt = directCnt;
    const order = orderKey;
    const fCnt = freqCounts;
    const fOff = freqOffset;
    const langCount = model.langCount;

    let s0 = 0, s1 = 0, unique = 0;
    let pendingSpace = false;
    let seen = false;
    for (let i = len - 1; i >= 0; i--) {
        const sym = asciiSym[text.charCodeAt(i)];
        if (sym === 0) {
            if (seen) pendingSpace = true;
            continue;
        }
        if (pendingSpace) {
            const key = (s0 << 5) | (s1 << 10);
            if (dCnt[key] === 0) order[unique++] = key;
            dCnt[key]++;
            s1 = s0; s0 = 0; pendingSpace = false;
        }
        if (seen) {
            const key = sym | (s0 << 5) | (s1 << 10);
            if (dCnt[key] === 0) order[unique++] = key;
            dCnt[key]++;
        }
        s1 = s0; s0 = sym; seen = true;
    }
    if (!seen) return "und";
    {
        const key = (s0 << 5) | (s1 << 10);
        if (dCnt[key] === 0) order[unique++] = key;
        dCnt[key]++;
    }

    let maxC = 1;
    for (let i = 0; i < unique; i++) {
        const c = dCnt[order[i]];
        fCnt[c]++;
        if (c > maxC) maxC = c;
    }
    let rank = 0;
    for (let f = maxC; f >= 1; f--) {
        fOff[f] = rank;
        rank += fCnt[f];
        fCnt[f] = 0;
    }
    for (let l = 0; l < langCount; l++) langScores[l] = 0;
    for (let i = 0; i < unique; i++) {
        const key = order[i];
        const r = fOff[dCnt[key]]++;
        dCnt[key] = 0;
        const ep = asciiEP[key];
        if (ep !== 0) {
            const start = ep >>> 4;
            const end = start + (ep & 0xF);
            for (let k = start; k < end; k++) {
                const lr = entryLR[k];
                const diff = r - (lr & 0xFF);
                const m = diff >> 31;
                langScores[lr >>> 8] += ((diff ^ m) - m) - MAX_DIFFERENCE;
            }
        }
    }
    let bestIdx = 0;
    let bestScore = langScores[0];
    for (let l = 1; l < langCount; l++) {
        if (langScores[l] < bestScore) {
            bestScore = langScores[l];
            bestIdx = l;
        }
    }
    // 技术名词容易让三元组得分接近。英语距首位不足 10% 时，再用不同的英语常用词消歧。
    const english = model.langCodes.indexOf("eng");
    if (bestIdx !== english && -langScores[english] > -bestScore * 0.9) {
        const words = text.slice(0, len).toLowerCase().match(/\b(?:the|this|that|these|those|there|with|are|have|has|was|were|will|would|you|your|they|their|which|what|when|where|can|could|should|from|not|and|for|but|some)\b/g);
        if (words && new Set(words).size >= 2) return "eng";
    }
    return model.langCodes[bestIdx];
}

// 通用三元组路径：Latin 重音文本（绝大多数 trigram 仍命中 15-bit 直接表）、Cyrillic 与 Arabic
function classifyWithTrigrams(text: string, len: number, script: TrigramScript): string {
    const model = compileScriptModel(script);
    const isLatin = script === "Latin";
    const asciiSym = model.asciiSym;
    const charSym = model.charSym;
    const asciiEP = model.asciiEP;
    const lower = bmpLower!;
    const dCnt = directCnt;
    const order = orderKey;
    const kc = htKeyCnt;
    const fCnt = freqCounts;
    const fOff = freqOffset;

    if (++tableGen === 0) { htGen.fill(0); tableGen = 1; }
    if (++overflowGen === 0) { ovGen.fill(0); overflowGen = 1; }

    let unique = 0;
    let s0 = 0, s1 = 0;
    let c0 = 0x20, c1 = 0x20;
    let seen = false;
    let pendingSpace = false;

    for (let i = len - 1; i >= 0; i--) {
        const rawC = text.charCodeAt(i);
        let sym: number;
        let loC: number;
        if (rawC < 128) {
            sym = asciiSym[rawC];
            if (sym === 0) {
                if (seen) pendingSpace = true;
                continue;
            }
            loC = (rawC >= 0x41 && rawC <= 0x5A) ? rawC + 32 : rawC;
        } else if ((rawC & 0xFC00) === 0xDC00 && i > 0 && (text.charCodeAt(i - 1) & 0xFC00) === 0xD800) {
            const hiC = text.charCodeAt(i - 1);
            const cp = ((hiC - 0xD800) << 10) + (rawC - 0xDC00) + 0x10000;
            if (isNonBmpLower(cp)) {
                clearDirectSlots(unique);
                return scoreFallback(text, len, model);
            }
            if (pendingSpace) {
                if (isLatin && s0 >= 0 && s0 < 27 && s1 >= 0 && s1 < 27) {
                    const key = (s0 << 5) | (s1 << 10);
                    if (dCnt[key] === 0) order[unique++] = key;
                    dCnt[key]++;
                } else if (s0 >= 0 && s1 >= 0) {
                    unique = recordHT((s0 << 6) | (s1 << 12), unique);
                } else {
                    unique = recordOV(0x20, c0, c1, unique);
                }
                s1 = s0; c1 = c0; s0 = 0; c0 = 0x20; pendingSpace = false;
            }
            if (seen) unique = recordOV(rawC, c0, c1, unique);
            s1 = s0; c1 = c0; s0 = -1; c0 = rawC; seen = true;
            unique = recordOV(hiC, c0, c1, unique);
            s1 = s0; c1 = c0; s0 = -1; c0 = hiC;
            i--;
            continue;
        } else {
            sym = charSym[rawC];
            if (sym === 0) {
                if (seen) pendingSpace = true;
                continue;
            }
            if (sym === 254) {
                clearDirectSlots(unique);
                return scoreFallback(text, len, model);
            }
            loC = lower[rawC];
        }

        if (pendingSpace) {
            if (isLatin && s0 >= 0 && s0 < 27 && s1 >= 0 && s1 < 27) {
                const key = (s0 << 5) | (s1 << 10);
                if (dCnt[key] === 0) order[unique++] = key;
                dCnt[key]++;
            } else if (s0 >= 0 && s1 >= 0) {
                unique = recordHT((s0 << 6) | (s1 << 12), unique);
            } else {
                unique = recordOV(0x20, c0, c1, unique);
            }
            s1 = s0; c1 = c0; s0 = 0; c0 = 0x20; pendingSpace = false;
        }

        if (seen) {
            if (isLatin && sym < 27 && s0 >= 0 && s0 < 27 && s1 >= 0 && s1 < 27) {
                const key = sym | (s0 << 5) | (s1 << 10);
                if (dCnt[key] === 0) order[unique++] = key;
                dCnt[key]++;
            } else if (sym < 64 && s0 >= 0 && s1 >= 0) {
                unique = recordHT(sym | (s0 << 6) | (s1 << 12), unique);
            } else {
                unique = recordOV(loC, c0, c1, unique);
            }
        }
        s1 = s0; c1 = c0; s0 = sym < 64 ? sym : -1; c0 = loC; seen = true;
    }

    if (!seen) return "und";
    if (isLatin && s0 >= 0 && s0 < 27 && s1 >= 0 && s1 < 27) {
        const key = (s0 << 5) | (s1 << 10);
        if (dCnt[key] === 0) order[unique++] = key;
        dCnt[key]++;
    } else if (s0 >= 0 && s1 >= 0) {
        unique = recordHT((s0 << 6) | (s1 << 12), unique);
    } else {
        unique = recordOV(0x20, c0, c1, unique);
    }

    let maxC = 1;
    for (let i = 0; i < unique; i++) {
        const slot = order[i];
        const c = slot < TAG_HT ? dCnt[slot] : slot < TAG_OV ? (kc[slot & 0xFFF] & 0x3FFF) : ovCnt[slot & 0xFFF];
        fCnt[c]++;
        if (c > maxC) maxC = c;
    }
    let rank = 0;
    for (let f = maxC; f >= 1; f--) {
        fOff[f] = rank;
        rank += fCnt[f];
        fCnt[f] = 0;
    }

    const langCount = model.langCount;
    const entryLR = model.entryLR;
    for (let l = 0; l < langCount; l++) langScores[l] = 0;

    for (let i = 0; i < unique; i++) {
        const slot = order[i];
        let r: number;
        let ep: number;
        if (slot < TAG_HT) {
            r = fOff[dCnt[slot]]++;
            dCnt[slot] = 0;
            ep = asciiEP![slot];
        } else if (slot < TAG_OV) {
            const packed = kc[slot & 0xFFF];
            r = fOff[packed & 0x3FFF]++;
            ep = lookupEP18(packed >>> 14, model);
        } else {
            fOff[ovCnt[slot & 0xFFF]]++;
            continue;
        }
        if (ep !== 0) {
            const start = ep >>> 4;
            const end = start + (ep & 0xF);
            for (let k = start; k < end; k++) {
                const lr = entryLR[k];
                const diff = r - (lr & 0xFF);
                const m = diff >> 31;
                langScores[lr >>> 8] += ((diff ^ m) - m) - MAX_DIFFERENCE;
            }
        }
    }

    let bestIdx = 0;
    let bestScore = langScores[0];
    for (let l = 1; l < langCount; l++) {
        if (langScores[l] < bestScore) {
            bestScore = langScores[l];
            bestIdx = l;
        }
    }
    return model.langCodes[bestIdx];
}

// 供 common.ts 快速路径调用（当已知文本全部属于单一拉丁或西里尔文字且长度 <= 2048 时，跳过二次 20-script 扫描）
export function detectTrigramLanguage(text: string, script: TrigramScript, isAsciiOnly = false): string {
    const len = text.length < MAX_SAMPLE_LENGTH ? text.length : MAX_SAMPLE_LENGTH;
    if (len === 0) return "und";
    if (script === "Latin" && isAsciiOnly) return classifyLatinAscii(text, len);
    ensureTables();
    return classifyWithTrigrams(text, len, script);
}

export function detectLanguageCode(text: string): string {
    if (!text) return "und";
    const ascii = ASCII_SCRIPT_TAG;
    let tags = bmpTag;
    const counts = scriptCounts;
    const len = text.length < MAX_SAMPLE_LENGTH ? text.length : MAX_SAMPLE_LENGTH;
    let latin = 0;
    let hasNonAscii = false;
    let hasAnyLetter = false;

    for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
            if (ascii[c]) latin++;
            continue;
        }
        if (!hasNonAscii) {
            if (tags === null) {
                ensureTables();
                tags = bmpTag!;
            }
            counts.fill(0);
            hasNonAscii = true;
        }
        let t: number;
        if ((c & 0xFC00) === 0xD800 && i + 1 < len) {
            const c2 = text.charCodeAt(i + 1);
            if ((c2 & 0xFC00) === 0xDC00) {
                const cp = ((c - 0xD800) << 10) + (c2 - 0xDC00) + 0x10000;
                i++;
                t = lookupNonBmpTag(cp);
            } else {
                continue;
            }
        } else {
            t = tags![c] & 0x3F;
        }
        if (t === 0) continue;
        if (t <= 20) {
            hasAnyLetter = true;
            counts[t - 1]++;
        } else if (t === 21) {
            hasAnyLetter = true;
        } else {
            counts[t - 33]++;
        }
    }

    if (!hasNonAscii) {
        if (latin === 0) return "und";
        return classifyLatinAscii(text, len);
    }
    if (!hasAnyLetter && latin === 0) return "und";
    counts[3] += latin;

    let topIdx = -1;
    let topCount = 0;
    for (let i = 0; i < SCRIPT_COUNT; i++) {
        const cnt = counts[i];
        if (cnt > topCount) {
            topCount = cnt;
            topIdx = i;
        }
    }

    if (topIdx === -1 || topCount === 0) return "und";
    if (topIdx === 1 && counts[0] > 0) return "jpn";
    if (topIdx === 3 || topIdx === 4 || topIdx === 5) {
        return classifyWithTrigrams(text, len, SCRIPT_CODES[topIdx] as TrigramScript);
    }
    return SCRIPT_CODES[topIdx];
}
