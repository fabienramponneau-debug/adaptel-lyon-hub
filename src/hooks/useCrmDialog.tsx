import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type DialogOptions = {
  title: string;
  description: string;
  action?: string;
  field?: string;
  destructive?: boolean;
  notice?: boolean;
};

export function useCrmDialog() {
  const [options, setOptions] = useState<DialogOptions | null>(null);
  const [text, setText] = useState("");
  const inputId = useId();
  const field = useRef<HTMLInputElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const resolver = useRef<((answer: string | null) => void) | null>(null);

  const finish = useCallback((answer: string | null) => {
    const resolve = resolver.current;
    resolver.current = null;
    setOptions(null);
    resolve?.(answer);
  }, []);

  useEffect(() => () => {
    resolver.current?.(null);
    resolver.current = null;
  }, []);

  const ask = useCallback((request: DialogOptions) => {
    if (resolver.current) return Promise.resolve(null);
    return new Promise<string | null>((resolve) => {
      resolver.current = resolve;
      setText("");
      setOptions(request);
    });
  }, []);

  const dialog = <AlertDialog open={options !== null} onOpenChange={(open) => {
    if (!open) finish(null);
  }}>
    {options && <AlertDialogContent className="z-[70]" onOpenAutoFocus={(event) => {
      if (!options.field && !options.notice) return;
      event.preventDefault();
      (options.field ? field.current : action.current)?.focus();
    }}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const value = text.trim();
        if (!options.field || value) finish(value);
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{options.title}</AlertDialogTitle>
          <AlertDialogDescription>{options.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {options.field && <div className="space-y-2">
          <Label htmlFor={inputId}>{options.field}</Label>
          <Input ref={field} id={inputId} value={text} onChange={(event) => setText(event.target.value)} />
        </div>}
        <AlertDialogFooter>
          {!options.notice && <AlertDialogCancel type="button">Annuler</AlertDialogCancel>}
          <Button ref={action} type="submit" variant={options.destructive ? "destructive" : "default"}
            disabled={!!options.field && !text.trim()}>
            {options.action ?? (options.notice ? "OK" : "Confirmer")}
          </Button>
        </AlertDialogFooter>
      </form>
    </AlertDialogContent>}
  </AlertDialog>;

  return { ask, dialog, isOpen: options !== null };
}
