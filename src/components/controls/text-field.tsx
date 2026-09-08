/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `TextField`, `TextArea`, `SearchField`),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: typed props, `ref` as a
 * plain prop (React 19).
 */
"use client";

import type {
  ChangeEvent,
  InputHTMLAttributes,
  RefAttributes,
  TextareaHTMLAttributes,
} from "react";

import { Icon } from "@/components/icon";

export type TextFieldProps = InputHTMLAttributes<HTMLInputElement>;

export function TextField({ className = "", ...rest }: TextFieldProps) {
  return <input className={className ? `field ${className}` : "field"} {...rest} />;
}

/**
 * `ref` is part of the props (React 19) and spread onto the textarea, so a
 * caller that has to move focus — the coach composer, after a question starter
 * fills it — can hold one without wrapping the control.
 */
export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> &
  RefAttributes<HTMLTextAreaElement>;

export function TextArea({ className = "", ...rest }: TextAreaProps) {
  return (
    <textarea
      className={className ? `field area ${className}` : "field area"}
      {...rest}
    />
  );
}

export type SearchFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "className"
> & {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
};

export function SearchField({ value, onChange, onClear, ...rest }: SearchFieldProps) {
  return (
    <div className="searchf">
      <Icon name="magnifier" className="lead" />
      <input
        className="field"
        type="search"
        value={value}
        onChange={onChange}
        {...rest}
      />
      {!!value && (
        <button type="button" className="clear" onClick={onClear} aria-label="Clear">
          <Icon name="xmark" />
        </button>
      )}
    </div>
  );
}
