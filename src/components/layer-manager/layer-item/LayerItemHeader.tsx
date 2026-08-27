import {
  IconChevronDown,
  IconChevronRight,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import IconButton from "./IconButton";
import styles from "./LayerItem.module.scss";

type LayerItemHeaderProps = {
  title: string;
  tooltip: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onClearCache: () => void;
  onRemove: () => void;
};

/** レイヤー1件の見出し行。常に表示され、右端の3ボタンで編集する */
export default function LayerItemHeader({
  title,
  tooltip,
  isExpanded,
  onToggleExpand,
  onClearCache,
  onRemove,
}: LayerItemHeaderProps) {
  return (
    <div
      className={`${styles.header} ${isExpanded ? styles.headerExpanded : ""}`}
    >
      <span className={styles.title} title={tooltip}>
        {title}
      </span>
      <div className={styles.actions}>
        <IconButton
          onClick={onClearCache}
          ariaLabel={`${title}のキャッシュをクリア`}
        >
          <IconRefresh stroke={2.4} />
        </IconButton>
        <IconButton
          onClick={onRemove}
          ariaLabel={`${title}を削除`}
          variant="danger"
        >
          <IconTrash stroke={2.4} />
        </IconButton>
        <IconButton
          onClick={onToggleExpand}
          ariaLabel={`${title}の設定を${isExpanded ? "折りたたむ" : "展開する"}`}
        >
          {isExpanded ? (
            <IconChevronDown stroke={2.4} />
          ) : (
            <IconChevronRight stroke={2.4} />
          )}
        </IconButton>
      </div>
    </div>
  );
}
