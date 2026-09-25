"use client";

import type {
  ChangeEvent,
  InputHTMLAttributes,
  RefAttributes,
  TextareaHTMLAttributes,
} from "react";

import { Icon } from "@/components/icon";

const withClass = (base: string, extra: string | undefined) =>
  extra ? `${base} ${extra}` : base;

export type TextFieldProps = InputHTMLAttributes<HTMLInputElement>;

/** A one-line input in a bordered box; the border turns "now" blue on focus. */
export function TextField({ className, ...rest }: TextFieldProps) {
  return <input className={withClass("nx-input", className)} {...rest} />;
}

/**
 * `ref` is an ordinary prop in React 19 and is passed through, so a caller
 * that moves focus (the coach composer) can hold one directly.
 */
export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> &
  RefAttributes<HTMLTextAreaElement>;

export function TextArea({ className, ...rest }: TextAreaProps) {
  return <textarea className={withClass("nx-input", className)} {...rest} />;
}

export type SearchFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "className"
> & {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
};

/** A search input with a leading glass and a clear button once it holds text. */
export function SearchField({ value, onChange, onClear, ...rest }: SearchFieldProps) {
  return (
    <div className="nx-search">
      <Icon name="magnifier" />
      <input
        className="nx-input"
        type="search"
        value={value}
        onChange={onChange}
        {...rest}
      />
      {value !== "" && (
        <button
          type="button"
          className="nx-search-clear"
          aria-label="Clear"
          onClick={onClear}
        >
          <Icon name="xmark" />
        </button>
      )}
    </div>
  );
}
