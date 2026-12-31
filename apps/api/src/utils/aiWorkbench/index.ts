/** AI 工作台纯函数出口（供服务层与单测复用） */
export * from './types.js'
export { normalizeTitleText, normalizeDashes, normalizeCellText, smartJoinWords, escapeHtml, decodeXmlEntities, dedupeKey, normalizeLinkKey, linksEqual } from './text.js'
export { parseDocxTitle, extractOrderNo, extractDatePrefix, optionMatchKey, titleHasOrderNo, stripDuplicateSuffix } from './title.js'
export {
  parsePriceSheet,
  parseSheetText,
  normalizeSheetText,
  parsePositionalSheet,
  detectPositionalColumns,
  parsePriceText,
  groupBands,
  classifyNoteText,
  splitNoteNames,
  attributeNoteNames,
  sheetDateHint
} from './sheet.js'
export {
  matchDocToRow,
  businessKeyOfText,
  buildMatchDicts,
  normalizeBrokerName,
  normalizeCardType,
  normalizeLimitType,
  normalizeQualifier,
  extractQualifier,
  splitBrokerPrefix,
  positionalBusinessKey,
  positionalTitle,
  allocatePositionalTitle,
  isRebateOrder,
  POSITIONAL_TITLE_SUFFIX,
  POSITIONAL_REBATE_TITLE_SUFFIX,
  TITLE_SEPARATORS,
  AUTO_MATCH_MIN_MARGIN,
  AUTO_MATCH_MIN_SCORE,
  type RowMatch,
  type RowMatchCandidate
} from './match.js'
export {
  composeDescription,
  isPlatformBanNoticeParagraph,
  stripPlatformBanNotice,
  DESCRIPTION_MAX_LENGTH,
  type DescriptionLink
} from './description.js'
export { resolveCategory, type CategoryMatch, type CategoryOption, type CategoryText } from './category.js'
export { decideItem, decidePositionalItem, PRICE_ALERT_RATIO, noteNameMatchesTitle } from './decision.js'
export { applyPriceDeduction, formatPriceYuan, toPriceCents } from './price.js'
export { planOptions, planGroupOptions, optionsEqual, collectLinks } from './options.js'
