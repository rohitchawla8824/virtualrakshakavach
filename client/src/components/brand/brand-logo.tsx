type BrandLogoProps = {
  size?: 'small' | 'medium' | 'large';
  className?: string;
};

const sizes = {
  small: 'size-10',
  medium: 'size-12',
  large: 'size-24',
};

export function BrandLogo({ size = 'medium', className = '' }: BrandLogoProps) {
  return (
    <span
      className={`inline-grid shrink-0 place-items-center overflow-hidden rounded-xl bg-white ${sizes[size]} ${className}`}
    >
      <picture className="size-full">
        <source srcSet="/virtuallogo.webp" type="image/webp" />
        <img
          src="/virtuallogo.jpeg"
          alt="Virtual Raksha Kavach logo"
          width={192}
          height={192}
          decoding="async"
          className="size-full scale-[1.12] object-contain"
        />
      </picture>
    </span>
  );
}
