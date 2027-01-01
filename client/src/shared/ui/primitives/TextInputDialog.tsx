import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from './Button';
import { DialogContent } from './Dialog';
import { Field, Input } from './Field';

export interface TextInputDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label: string;
  initialValue: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: (value: string) => Promise<void> | void;
}

export function TextInputDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  initialValue,
  placeholder,
  confirmText = '保存',
  cancelText = '取消',
  onConfirm,
}: TextInputDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const inputId = useId();

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setError('');
    setBusy(false);
  }, [open, initialValue]);

  const submit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (busy) return;
    const nextValue = value.trim();
    if (!nextValue) {
      setError(`${label}不能为空`);
      return;
    }
    if (nextValue === initialValue.trim()) {
      onOpenChange(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm(nextValue);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      open={open}
      onOpenChange={(nextOpen) => { if (!busy) onOpenChange(nextOpen); }}
      title={title}
      description={description}
      size="sm"
      footer={(
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{cancelText}</Button>
          <Button type="submit" form={formId} loading={busy}>{confirmText}</Button>
        </>
      )}
    >
      <form id={formId} onSubmit={(event) => void submit(event)}>
        <Field label={label} required htmlFor={inputId} error={error}>
          <Input
            id={inputId}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError('');
            }}
            placeholder={placeholder}
            autoFocus
            disabled={busy}
          />
        </Field>
      </form>
    </DialogContent>
  );
}
