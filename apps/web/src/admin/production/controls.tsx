import { Button, ConfirmDialog, toast } from '@nocoo/basalt';
import { Banner } from '@nocoo/basalt/components/banner';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@nocoo/basalt/components/select';
import { ArrowLeft } from '@nocoo/basalt/icons';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { errorMessage } from '../model';

export function Choice({
  label,
  value,
  defaultValue,
  onChange,
  options,
  id,
  name,
  disabled,
  onFocus,
  className = 'studio-select-trigger',
  align = 'end',
}: {
  label: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  options: readonly { value: string; label: string; group?: string }[];
  id?: string;
  name?: string;
  disabled?: boolean;
  onFocus?: () => void;
  className?: string;
  align?: 'start' | 'center' | 'end';
}) {
  const groups = [...new Set(options.map((option) => option.group))];
  return (
    <Select
      name={name}
      value={value}
      defaultValue={defaultValue}
      onValueChange={onChange}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        className={className}
        aria-label={label}
        onFocus={onFocus}
        title={options.find((option) => option.value === value)?.label}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="studio-select-content" align={align} collisionPadding={12}>
        {groups.map((group) => (
          <SelectGroup key={group ?? 'options'}>
            {group && <SelectLabel>{group}</SelectLabel>}
            {options
              .filter((option) => option.group === group)
              .map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Confirm({
  title,
  description,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  onConfirm: () => Promise<boolean> | Promise<void>;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  return (
    <ConfirmDialog
      open
      loading={pending}
      title={title}
      confirmLabel={title}
      cancelLabel="取消"
      description={
        error ? (
          <>
            {description}
            <span role="alert" className="admin-error studio-confirm-error">
              {error}
            </span>
          </>
        ) : (
          description
        )
      }
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      onConfirm={async () => {
        setPending(true);
        setError('');
        try {
          if ((await onConfirm()) !== false) onClose();
          else setError('操作未完成，请关闭对话框查看提示后重试。');
        } catch (cause) {
          setError(errorMessage(cause));
        } finally {
          setPending(false);
        }
      }}
    />
  );
}

export function CopyButton({
  label,
  read,
  disabled = false,
}: {
  disabled?: boolean;
  label: string;
  read: () => string | { html: string; text: string };
}) {
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      loading={pending}
      disabled={disabled}
      onClick={async () => {
        setPending(true);
        try {
          const result = read();
          if (typeof result === 'string') await navigator.clipboard.writeText(result);
          else
            await navigator.clipboard.write([
              new ClipboardItem({
                'text/html': new Blob([result.html], { type: 'text/html' }),
                'text/plain': new Blob([result.text], { type: 'text/plain' }),
              }),
            ]);
          toast.success('已复制');
        } catch (cause) {
          toast.danger(`复制失败，请重试：${errorMessage(cause)}`);
        } finally {
          setPending(false);
        }
      }}
    >
      {label}
    </Button>
  );
}

export function Failure({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <Banner
      tone="danger"
      size="sm"
      role="alert"
      description={error}
      action={
        retry ? (
          <Banner.Action variant="secondary" onClick={retry}>
            重新加载
          </Banner.Action>
        ) : undefined
      }
    />
  );
}

export function DraftConflicts({
  fields,
  resolve,
}: {
  fields: readonly string[];
  resolve: (keep: boolean) => void;
}) {
  if (!fields.length) return null;
  return (
    <Banner
      tone="warning"
      size="sm"
      role="alert"
      description={`这些字段在服务端也有修改，你的输入已保留：${fields.join('、')}。核对后再保存。`}
      action={[
        <Banner.Action key="server" variant="secondary" onClick={() => resolve(false)}>
          采用服务端内容
        </Banner.Action>,
        <Banner.Action key="mine" variant="secondary" onClick={() => resolve(true)}>
          保留我的输入
        </Banner.Action>,
      ]}
    />
  );
}

export function BackTitle({
  to,
  onClick,
  backLabel,
  title,
  disabled,
}: {
  to?: string;
  onClick?: () => void;
  backLabel: string;
  title: ReactNode;
  disabled?: boolean;
}) {
  return (
    <span className="studio-title-group">
      {to ? (
        <Button asChild variant="ghost" size="icon">
          <Link to={to} aria-label={backLabel}>
            <ArrowLeft size={18} />
          </Link>
        </Button>
      ) : (
        <Button variant="ghost" size="icon" aria-label={backLabel} disabled={disabled} onClick={onClick}>
          <ArrowLeft size={18} aria-hidden="true" />
        </Button>
      )}
      <span>{title}</span>
    </span>
  );
}
