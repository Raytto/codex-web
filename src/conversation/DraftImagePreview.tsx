import { useEffect, useRef, useState, type ReactNode } from "react";
import { File as FileIcon, FileImage, X } from "lucide-react";
import { fileThumbnailUrl, fileUrl, type WorkFile } from "../api";

export type DraftAttachment = File | WorkFile;

function useLocalImageUrl(file: File | null) {
  const [source, setSource] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSource({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return source?.file === file ? source.url : undefined;
}

export function DraftAttachmentLabel({ file, onPreview, children, icon }: {
  file: DraftAttachment;
  onPreview: (file: DraftAttachment) => void;
  children?: ReactNode;
  icon?: ReactNode;
}) {
  const local = file instanceof File;
  const name = local ? file.name : file.original_name;
  const isImage = (local ? file.type : file.mime_type).startsWith("image/");
  const localUrl = useLocalImageUrl(local && isImage ? file : null);
  const thumbnail = local ? localUrl : fileThumbnailUrl(file);
  const [failedUrl, setFailedUrl] = useState<string>();
  const label = children ?? <span className="attachment-chip-name">{name}</span>;
  if (!isImage) return <>{icon ?? <FileIcon size={14} />}{label}</>;

  return <button type="button" className="draft-image-button" aria-label={`预览图片 ${name}`} aria-haspopup="dialog" onClick={() => onPreview(file)}>
    {thumbnail && failedUrl !== thumbnail
      ? <img src={thumbnail} alt="" onError={() => setFailedUrl(thumbnail)} />
      : <FileImage size={20} />}
    {label}
  </button>;
}

export function DraftImagePreview({ file, onClose }: { file: DraftAttachment; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const local = file instanceof File;
  const localUrl = useLocalImageUrl(local ? file : null);
  const src = local ? localUrl : fileUrl(file);
  const name = local ? file.name : file.original_name;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="draft-image-dialog ui-dialog" aria-label={`图片预览 ${name}`}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header><strong>{name}</strong><button type="button" autoFocus onClick={onClose} aria-label="关闭图片预览"><X size={20} /></button></header>
    {failed ? <p role="alert">无法显示这张图片。</p> : src && <img src={src} alt={name} onError={() => setFailed(true)} />}
  </dialog>;
}
