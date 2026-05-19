// 3 orbs grandes desfocados que dão a sensação de luz quente ambiente.
// Estilos vêm de styles-lumen.css (.atmosphere + .orb + variantes).

export default function Atmosphere() {
  return (
    <div className="atmosphere" aria-hidden="true">
      <div className="orb orb-1" />
      <div className="orb orb-2" />
      <div className="orb orb-3" />
    </div>
  );
}
