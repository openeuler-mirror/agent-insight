import { useI18n } from '@/i18n/provider';
import strings from './ui-strings.json';
import type { TranslationValues } from '@/i18n/messages';
export { useI18n as useLocale } from '@/i18n/provider';
export function useDiagnosisText() {
 const {t}=useI18n();
 const translate=(key: string, values?: TranslationValues)=>t(key,values);
 const label=<T,>(value:T):T=>{
  if(typeof value==='string') {const key=(strings as Record<string,string>)[value];return (key?t(key):value) as T;}
  if(Array.isArray(value))return value.map(label) as T;
  return value;
 };
 return Object.assign(translate,{label});
}
