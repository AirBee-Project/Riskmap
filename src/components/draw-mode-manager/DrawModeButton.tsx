import type { IconProps } from "@tabler/icons-react";
import styles from "./DrawModeButton.module.scss";

//右下に置かれるボタンひとつあたりのコンポーネント

type DrawModeButtonProps = {
  icon: React.ComponentType<IconProps>;
  isActive: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
};

export default function DrawModeButton({
  icon: Icon,
  isActive,
  onClick,
}: DrawModeButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${styles.circleButton} ${
        isActive ? styles.circleButtonActive : ""
      }`}
    >
      <Icon size={18} />
    </button>
  );
}
