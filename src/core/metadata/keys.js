'use strict';

const X = require('../xml/xmlParser');
const registry = require('./registry');

/**
 * The Salesforce identity of a repeated element, e.g. a <fieldPermissions>
 * entry is identified by its <field>, a <layoutAssignments> entry by
 * <layout> + <recordType>. Returns null when the element has no usable
 * identity (then only an exact content match counts as a duplicate).
 */
function keyOf(el, spec) {
  // an identity held in an attribute - a component's <targetConfig targets="..."> or <property name="...">; a list
  // of targets is one identity, however it is ordered
  const attrs = (spec.key || []).map(n => [n, (el.attrs || []).find(a => a.name === n)]).filter(([, a]) => a);
  if (attrs.length) return { value: attrs.map(([n, a]) => n + '=' + String(a.value).split(',').map(v => v.trim()).filter(Boolean).sort().join(',')).join('|'), kind: 'key' };
  if (!X.hasElementChildren(el)) {
    return { value: X.textOf(el), kind: 'text' };
  }
  const parts = [];
  for (const name of spec.key || []) {
    // a key can be one level down: "componentInstance/identifier" - a FlexiPage item is the component it holds
    let c = el;
    for (const step of name.split('/')) c = c && X.childByName(c, step);
    if (c && !X.hasElementChildren(c)) parts.push(name + '=' + X.textOf(c));
  }
  if (!parts.length) return null;
  return { value: parts.join('|'), kind: 'key' };
}

function specAt(typeName, path, tag) {
  return registry.specFor(typeName, path, tag);
}

/** Human readable label for an entry, used in the compare view. */
function labelOf(el, spec) {
  if (!X.hasElementChildren(el)) {
    const t = X.textOf(el);
    return t.length > 60 ? t.slice(0, 57) + '\u2026' : t;
  }
  const k = keyOf(el, spec);
  if (!k) return '';
  return k.value.split('|').map(p => p.slice(p.indexOf('=') + 1)).join(' / ');
}

/**
 * Entry order the way Salesforce writes it: plain character order, case
 * sensitive - "ACME_Agreement__c" before "Account__c", because capitals come
 * before lowercase letters.
 */
function compareKeys(a, b) {
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

module.exports = { keyOf, specAt, labelOf, compareKeys };
