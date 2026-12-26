/**
 * 属灵书库 v6.6.7 去重合并后的旧书籍 ID 映射表（removedBookId -> canonicalBookId）。
 * 启动与恢复备份时用于无缝迁移用户 localStorage 中已有的阅读进度、书架、书签、划线与笔记，严禁丢失历史记录。
 */
export const BOOK_ID_MIGRATION_MAP = Object.freeze({
  "b_76c190ae43a3": "b_b6dac245ad3b",
  "b_b0bdff534e3e": "b_68dc7c8d6c8d",
  "b_1ce8a19a4dfc": "b_d12207c8cdfe",
  "b_b8ce7d48fe14": "b_d12207c8cdfe",
  "b_6f085a7d7e16": "b_005f2a56cc3b",
  "b_d02e712ef0c0": "b_3f6a0a7073ed",
  "b_112add02daab": "b_1f9ac3c2f34e",
  "b_9a08688d562b": "b_c4a63d2cf9da",
  "b_41253142e9cc": "b_383b16a2620c",
  "b_feeef1f7aa85": "b_d9774f412c36",
  "b_e58f2bc7398a": "b_f277fc98da17",
  "b_5a52409a6ca3": "b_876fecbcf2d2",
  "b_2f771a1cb093": "b_876fecbcf2d2",
  "b_2825636b3942": "b_0ad64531df20",
  "b_fbab1af32900": "b_0ad64531df20",
  "b_dec3d055c3f7": "b_456c4005da87",
  "b_e359e3d6948b": "b_87dd0a1af54d",
  "b_573559fbf949": "b_366457928f44",
  "b_a1ae27345149": "b_20fe5586c2cb",
  "b_2ec509567d35": "b_6ed129171ebd",
  "b_360582ba66c9": "b_12cec397c4ba",
  "b_7ad458ac1595": "b_6495bf337fd7",
  "b_d29dab9205ab": "b_8c0cbcd3037b",
  "b_249c7a36a2c4": "b_44d18de0ca55",
  "b_34de91df430e": "b_252e4ee75010",
  "b_6cf7bda6e11f": "b_49649f64cecc",
  "b_26d15e468a7d": "b_ce2303823805",
  "b_61cfadeef1a7": "b_0a29b0183bb7",
  "b_7d2ab4146332": "b_271d591ccf0c",
  "b_44efa48bbe9b": "b_60e0640bd5e5",
  "b_cb1a0a168221": "b_4dab7524d460",
  "b_bf940816e47b": "b_d4d73755221f",
  "b_2735ff3aff4a": "b_c4e5c7e93d6d",
  "b_71db46bb38cb": "b_32a9b752daa7",
  "b_b8f3352de08e": "b_c9147122b972",
  "b_832c1a0421ed": "b_ba24efd5e6f9",
  "b_8f026eb3dfd9": "b_7afb194e3693",
  "b_9fc7e67d51f5": "b_7afb194e3693",
  "b_34ca97c913ba": "b_abb77eca93fd",
  "b_62e80da762d4": "b_e4498e766a9a",
  "b_3ce85860ecad": "b_21e1b94446ca",
  "b_feef4d3d65e9": "b_6758cec87186",
  "b_ddab63e268d7": "b_7409d7e5d7b5",
  "b_3e5cc31233dd": "b_cf3250db8e54",
  "b_9adc237859c5": "b_f87d9939597d",
  "b_2f21194e96cf": "b_65a0a05ecfd2",
  "b_ee2b1c805cc2": "b_9acfefc3474a",
  "b_d1207c1ac5a9": "b_c1067758d74a",
  "b_07546ed094a0": "b_4abf4f5f9288",
  "b_f96445a0700c": "b_9285a40462ee",
  "b_886965a7fcac": "b_d95065becba7",
  "b_921a8e958a68": "b_03dc66821e8c",
  "b_aee1e77fe264": "b_103ab025c3c9",
  "b_dd921edce57c": "b_9e1886589252",
  "b_78662dce54b4": "b_eb644c6f163d"
});

/** 将任意书籍 ID 规范解析为当前唯一主条目 ID */
export function resolveCanonicalBookId(bookId) {
  let cur = String(bookId || "").trim();
  if (!cur) return "";
  const visited = new Set();
  while (Object.prototype.hasOwnProperty.call(BOOK_ID_MIGRATION_MAP, cur) && !visited.has(cur)) {
    visited.add(cur);
    cur = BOOK_ID_MIGRATION_MAP[cur];
  }
  return cur;
}
