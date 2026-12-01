import { planetArtwork } from '../artwork';
import type { PlanetId } from '../reading';

export function PlanetOrb({ id }: { id: PlanetId }) {
  return <img className="planet-orb" data-planet={id} src={planetArtwork[id]} alt=""
    width={320} height={320} decoding="async" />;
}
