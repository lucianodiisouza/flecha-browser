/** Which text fields Flecha reads when asked to help with writing. Passwords, cards and codes are never read. */

export interface FieldTraits {
  /** An input's type; empty for a textarea or a rich text editor. */
  type: string;
  autocomplete: string;
  /** Its name, id, label and placeholder, which often say what the type doesn't. */
  hints: string[];
  /** Shown as dots by the page's CSS. */
  masked: boolean;
}

/** The input types that hold sentences. The others (email, number, date…) have nothing to rewrite. */
const SENTENCES = new Set(['', 'text', 'search']);
export const holdsSentences = (type: string) => SENTENCES.has(type.toLowerCase());

const SECRET_WORDS = new Set([
  'password', 'passwd', 'passwort', 'kennwort', 'pwd', 'passcode', 'passphrase', 'mdp', 'pin', 'otp', 'totp', 'mfa', '2fa', 'tan',
  'cvv', 'cvv2', 'cvc', 'cvc2', 'csc', 'cvn', 'iban', 'ssn', 'secret', 'token', 'ccnumber', 'ccnum', 'cardnumber', 'creditcard', 'verificationcode', 'onetimecode',
  'senha', 'contrasena', 'cpf', 'cnpj', 'dni', 'curp',
]);
const SECRET_PHRASES = /mot de passe|(?:card|cc|carte) (?:number|num|no|nr)\b|num[eé]ro de (?:la )?carte|credit card|carte de cr[eé]dit|security code|code de s[eé]curit[eé]|verification code|code de v[eé]rification|one time (?:code|password)|code [aà] usage unique|private key|seed phrase|recovery phrase/;
/**
 * Portuguese, Spanish and Italian, without accents (words). "Cartão" and "clave" also name a greeting card and a
 * keyword, so by themselves they count only as the whole hint.
 */
const SECRET_ROMANCE = new RegExp(
  [
    '^(?:o |a |la |el |il |seu |sua |su |tu )?(?:cartao|tarjeta|clave)$',
    '(?:cartao|tarjeta|carta) (?:de |di )?(?:credito|debito)',
    '(?:numero|num|n|dados|datos|dati) (?:(?:do|de|da|di|del|della|la|sua|tu|su) ){0,2}(?:cartao|tarjeta|carta)',
    '(?:codigo|codice) (?:(?:de|di) )?(?:seguranca|seguridad|sicurezza|verificacao|verificacion|verifica|acesso|acceso|accesso|uso unico)',
    '(?:clave|chave|chiave) (?:de acceso|secreta|privada|privata|segreta)',
    'codice fiscale|parola d.ordine',
    '(?:frase|palabras|palavras|parole) (?:(?:de|di) )?(?:semilla|semente|recuperacion|recuperacao|recupero)',
  ].join('|'),
);

/** "cardNumber", "card_number" and "Card number" are the same three times, and "código" is "codigo". */
const words = (hint: string) => hint.normalize('NFD').replace(/\p{M}/gu, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function isPrivateField({ type, autocomplete, hints, masked }: FieldTraits): boolean {
  if (masked || /^(?:password|hidden)$/i.test(type)) return true;
  if (/(?:^|\s)(?:cc-|one-time-code|current-password|new-password)/i.test(autocomplete)) return true;
  return hints.some((hint) => {
    const found = words(hint);
    // A long hint is a sentence about the field ("never give your password"), not its name.
    return found.length <= 6 && (found.some((w) => SECRET_WORDS.has(w)) || SECRET_PHRASES.test(found.join(' ')) || SECRET_ROMANCE.test(found.join(' ')));
  });
}
