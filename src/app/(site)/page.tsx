import { demo } from "@/site/demo";
import { Demo } from "./demo";
import { Harder } from "./harder";
import {
  Access,
  Cost,
  Gate,
  Memory,
  Score,
  Security,
  Sheepdog,
} from "./sections";

export default function Front() {
  return (
    <>
      <Demo demo={demo} />
      <Sheepdog />
      <Gate />
      <Access />
      <Memory />
      <Score />
      <Cost />
      <Security />
      <Harder />
    </>
  );
}
