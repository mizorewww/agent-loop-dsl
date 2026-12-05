import type {ReactNode} from 'react';
import {Highlight, type PrismTheme} from 'prism-react-renderer';
import clsx from 'clsx';

import styles from './styles.module.css';

/** Token colours are CSS variables, so the same markup works in light and dark mode without a re-render. */
const theme: PrismTheme = {
  plain: {color: 'var(--hc-fg)', backgroundColor: 'transparent'},
  styles: [
    {types: ['comment', 'prolog', 'doctype', 'cdata'], style: {color: 'var(--hc-comment)'}},
    {types: ['keyword', 'operator', 'important', 'atrule'], style: {color: 'var(--hc-keyword)'}},
    {types: ['string', 'char', 'attr-value', 'template-string'], style: {color: 'var(--hc-string)'}},
    {types: ['function', 'method'], style: {color: 'var(--hc-function)'}},
    {types: ['number', 'boolean', 'constant'], style: {color: 'var(--hc-number)'}},
    {types: ['class-name', 'builtin', 'maybe-class-name'], style: {color: 'var(--hc-type)'}},
    {types: ['property', 'parameter', 'variable'], style: {color: 'var(--hc-fg)'}},
    {types: ['punctuation'], style: {color: 'var(--hc-punct)'}},
  ],
};

export function Code({code, language = 'tsx', className}: {code: string; language?: string; className?: string}): ReactNode {
  return (
    <Highlight code={code.trim()} language={language} theme={theme}>
      {({tokens, getLineProps, getTokenProps}) => (
        <pre className={clsx(styles.pre, className)}>
          <code>
            {tokens.map((line, i) => (
              <span key={i} {...getLineProps({line})} className={styles.line}>
                {line.map((token, j) => (
                  <span key={j} {...getTokenProps({token})} />
                ))}
                {'\n'}
              </span>
            ))}
          </code>
        </pre>
      )}
    </Highlight>
  );
}

/** A code panel with a file-name bar. `aside` sits on the right of the bar. */
export function CodeWindow({
  file,
  aside,
  children,
  className,
}: {
  file: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <div className={clsx(styles.window, className)}>
      <div className={styles.bar}>
        <span className={styles.dots} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className={styles.file}>{file}</span>
        {aside ? <span className={styles.aside}>{aside}</span> : null}
      </div>
      <div className={styles.body}>{children}</div>
    </div>
  );
}
