import React, { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

/**
 * Reusable in-app confirmation & optional text-input dialog.
 * Replaces window.confirm and window.prompt for AI Studio iframe compatibility.
 */
const ConfirmDialogBody = ({
  title = 'Confirm Action',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'primary', // 'primary' | 'danger' | 'warning'
  requireInput = false,
  inputLabel = 'Reason',
  inputPlaceholder = 'Enter details...',
  onConfirm,
  onCancel,
}) => {
  const [inputValue, setInputValue] = useState('');

  const buttonStyles = {
    primary: 'bg-blue-600 hover:bg-blue-700 text-white',
    danger: 'bg-red-600 hover:bg-red-700 text-white',
    warning: 'bg-orange-600 hover:bg-orange-700 text-white',
  };

  const handleConfirm = (e) => {
    e.preventDefault();
    if (requireInput && !inputValue.trim()) return;
    onConfirm(requireInput ? inputValue.trim() : true);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <AlertTriangle
              size={20}
              className={variant === 'danger' ? 'text-red-500' : 'text-blue-600'}
            />
            <h3 id="confirm-dialog-title" className="font-bold text-slate-800 text-base">
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
            aria-label="Close dialog"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4">
          {message && <p className="text-sm text-slate-600 leading-relaxed">{message}</p>}

          {requireInput && (
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                {inputLabel}
              </label>
              <input
                type="text"
                autoFocus
                required
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder={inputPlaceholder}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={requireInput && !inputValue.trim()}
              className={`px-4 py-2 rounded-xl text-sm font-bold transition disabled:opacity-50 ${buttonStyles[variant] || buttonStyles.primary}`}
            >
              {confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

const ConfirmDialog = ({ isOpen, ...props }) => {
  if (!isOpen) return null;
  return <ConfirmDialogBody {...props} />;
};

export default ConfirmDialog;
