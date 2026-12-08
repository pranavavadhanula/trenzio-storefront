import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import {
  ContactShadows,
  Environment,
  Lightformer,
  Line,
  OrbitControls,
  RoundedBox,
  Sparkles,
} from '@react-three/drei';
import type { Product } from '../../types';

const BRASS = '#b19a76';
const CREAM = '#efe7da';
const CREAM_LIGHT = '#f7f2e9';
const CREAM_DARK = '#e2d8c8';
const INTERIOR = '#e9dfd0';
const FLOOR = '#e6ddcf';
const WALL = '#f1ebe1';

const FALLBACK_COLORS = [
  '#c8b7a1',
  '#8f8374',
  '#d9cdbb',
  '#a6a99b',
  '#6f6a62',
  '#e7ddd0',
  '#b9a58d',
  '#9aa3a6',
];

function safeColor(product: Product, index: number) {
  const raw = product.colors?.find((color) => color.hex)?.hex;
  if (raw && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim())) {
    return raw.trim();
  }
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function extrudeShape(shape: THREE.Shape) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    steps: 1,
    curveSegments: 8,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
  });
  geometry.center();
  geometry.computeVertexNormals();
  return geometry;
}

const TOP_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.2, 0.36);
  shape.lineTo(-0.32, 0.12);
  shape.quadraticCurveTo(-0.34, 0.07, -0.29, 0.03);
  shape.lineTo(-0.24, 0.07);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.2, -0.42);
  shape.quadraticCurveTo(-0.2, -0.45, -0.17, -0.45);
  shape.lineTo(0.17, -0.45);
  shape.quadraticCurveTo(0.2, -0.45, 0.2, -0.42);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.24, 0.07);
  shape.lineTo(0.29, 0.03);
  shape.quadraticCurveTo(0.34, 0.07, 0.32, 0.12);
  shape.lineTo(0.2, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const DRESS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.19, 0.36);
  shape.lineTo(-0.3, 0.14);
  shape.lineTo(-0.22, 0.06);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.25, -0.47);
  shape.quadraticCurveTo(0, -0.5, 0.25, -0.47);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.22, 0.06);
  shape.lineTo(0.3, 0.14);
  shape.lineTo(0.19, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const PANTS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.17, 0.4);
  shape.lineTo(0.17, 0.4);
  shape.lineTo(0.2, -0.02);
  shape.lineTo(0.16, -0.46);
  shape.lineTo(0.03, -0.46);
  shape.lineTo(0.005, -0.04);
  shape.lineTo(-0.005, -0.04);
  shape.lineTo(-0.03, -0.46);
  shape.lineTo(-0.16, -0.46);
  shape.lineTo(-0.2, -0.02);
  shape.closePath();
  return extrudeShape(shape);
})();

function geometryFor(product: Product) {
  if (product.category === 'Pants') return PANTS_GEOMETRY;
  if (product.category === 'Traditional' || product.gender === 'Women') {
    return product.name.toLowerCase().includes('dress') ||
      product.name.toLowerCase().includes('gown') ||
      product.category === 'Traditional'
      ? DRESS_GEOMETRY
      : TOP_GEOMETRY;
  }
  return TOP_GEOMETRY;
}

function Hanger() {
  const railY = 2.1;
  return (
    <group>
      {/* Hook looped over the brass rail */}
      <mesh position={[0, railY + 0.045, 0]} rotation={[0, Math.PI / 2, 0]}>
        <torusGeometry args={[0.045, 0.006, 6, 18, Math.PI * 1.35]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      <mesh position={[0, railY - 0.04, 0]}>
        <cylinderGeometry args={[0.006, 0.006, 0.12, 6]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      {/* Slim wooden hanger */}
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0, railY - 0.1, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
    </group>
  );
}

type ItemProps = {
  product: Product;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  setCursor: (cursor: string) => void;
};

function HangingGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
}: ItemProps & { position: [number, number, number] }) {
  const group = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState(false);
  const color = safeColor(product, index);
  const geometry = geometryFor(product);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.05 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onSelect(product.id);
  };

  return (
    <group position={position}>
      <Hanger />
      <group ref={group} position={[0, 1.52, 0]}>
        <mesh
          geometry={geometry}
          castShadow
          onClick={activate}
          onPointerOver={(event) => {
            event.stopPropagation();
            setHovered(true);
            setCursor('pointer');
            onHover(product.id);
          }}
          onPointerOut={() => {
            setHovered(false);
            setCursor('');
            onHover(null);
          }}
        >
          <meshStandardMaterial
            color={color}
            roughness={0.86}
            metalness={0.02}
            side={THREE.DoubleSide}
            emissive={selected ? '#b19a76' : hovered ? '#8a7458' : '#000000'}
            emissiveIntensity={selected ? 0.28 : hovered ? 0.16 : 0}
          />
        </mesh>
      </group>
    </group>
  );
}

function FoldedGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
}: ItemProps & { position: [number, number, number] }) {
  const color = safeColor(product, index);
  const [hovered, setHovered] = useState(false);
  const group = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.06 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onSelect(product.id);
  };

  return (
    <group ref={group} position={position}>
      {[0, 1, 2].map((layer) => (
        <RoundedBox
          key={layer}
          args={[0.36, 0.055, 0.3]}
          radius={0.014}
          smoothness={3}
          position={[layer === 1 ? 0.012 : 0, 0.035 + layer * 0.052, layer === 2 ? 0.008 : 0]}
          rotation={[0, layer === 1 ? 0.04 : layer === 2 ? -0.03 : 0, 0]}
          castShadow
        >
          <meshStandardMaterial
            color={color}
            roughness={0.9}
            metalness={0.02}
            emissive={selected ? '#b19a76' : '#000000'}
            emissiveIntensity={selected ? 0.24 : 0}
          />
        </RoundedBox>
      ))}
      <mesh
        position={[0, 0.1, 0]}
        onClick={activate}
        onPointerOver={(event) => {
          event.stopPropagation();
          setHovered(true);
          setCursor('pointer');
          onHover(product.id);
        }}
        onPointerOut={() => {
          setHovered(false);
          setCursor('');
          onHover(null);
        }}
      >
        <boxGeometry args={[0.42, 0.26, 0.36]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  );
}

function Door({
  side,
  open,
  onToggle,
  setCursor,
}: {
  side: -1 | 1;
  open: boolean;
  onToggle: () => void;
  setCursor: (cursor: string) => void;
}) {
  const pivot = useRef<THREE.Group>(null);
  const progress = useRef(0);
  const [hovered, setHovered] = useState(false);

  useFrame((_, delta) => {
    const target = open ? 1 : 0;
    progress.current = THREE.MathUtils.damp(
      progress.current,
      target,
      4.2,
      Math.min(delta, 0.06)
    );
    if (pivot.current) {
      pivot.current.rotation.y = side * progress.current * 1.75;
    }
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onToggle();
  };

  return (
    <group ref={pivot} position={[side * 1.68, 0, 0.75]}>
      <RoundedBox
        args={[1.58, 3.02, 0.07]}
        radius={0.018}
        smoothness={3}
        position={[side * -0.8, 1.69, 0]}
        castShadow
        onClick={handleClick}
        onPointerOver={(event) => {
          event.stopPropagation();
          setHovered(true);
          setCursor('pointer');
        }}
        onPointerOut={() => {
          setHovered(false);
          setCursor('');
        }}
      >
        <meshStandardMaterial
          color={hovered ? '#f3ecdf' : CREAM}
          roughness={0.52}
          metalness={0.04}
        />
      </RoundedBox>

      {/* Recessed panel and inner trim */}
      <RoundedBox
        args={[1.3, 2.52, 0.035]}
        radius={0.012}
        smoothness={3}
        position={[side * -0.8, 1.72, 0.045]}
      >
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.58} metalness={0.03} />
      </RoundedBox>
      <RoundedBox
        args={[1.14, 2.34, 0.02]}
        radius={0.008}
        smoothness={2}
        position={[side * -0.8, 1.72, 0.062]}
      >
        <meshStandardMaterial color={CREAM_DARK} roughness={0.66} metalness={0.02} />
      </RoundedBox>

      {/* Brass pull */}
      <mesh position={[side * -1.52, 1.62, 0.11]}>
        <cylinderGeometry args={[0.016, 0.016, 0.5, 10]} />
        <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
      </mesh>
      {[1.36, 1.88].map((y) => (
        <mesh key={y} position={[side * -1.52, y, 0.075]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.011, 0.011, 0.07, 8]} />
          <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
        </mesh>
      ))}
    </group>
  );
}

function WardrobeFrame() {
  return (
    <group>
      {/* Plinth and cornice */}
      <RoundedBox args={[3.58, 0.16, 1.66]} radius={0.03} smoothness={3} position={[0, 0.08, 0]} castShadow>
        <meshStandardMaterial color={CREAM_DARK} roughness={0.62} metalness={0.03} />
      </RoundedBox>
      <RoundedBox args={[3.62, 0.12, 1.7]} radius={0.028} smoothness={3} position={[0, 3.26, 0]} castShadow>
        <meshStandardMaterial color={CREAM} roughness={0.5} metalness={0.04} />
      </RoundedBox>

      {/* Carcass */}
      {[-1.68, 1.68].map((x) => (
        <RoundedBox
          key={x}
          args={[0.1, 3.12, 1.54]}
          radius={0.02}
          smoothness={3}
          position={[x, 1.7, 0]}
          castShadow
        >
          <meshStandardMaterial color={CREAM} roughness={0.56} metalness={0.03} />
        </RoundedBox>
      ))}
      <RoundedBox args={[3.26, 3.12, 0.08]} radius={0.015} smoothness={2} position={[0, 1.7, -0.73]}>
        <meshStandardMaterial color={INTERIOR} roughness={0.88} metalness={0.01} />
      </RoundedBox>
      <RoundedBox args={[3.24, 0.06, 1.46]} radius={0.012} smoothness={2} position={[0, 0.19, 0]}>
        <meshStandardMaterial color={CREAM_DARK} roughness={0.78} />
      </RoundedBox>
      <RoundedBox args={[3.24, 0.05, 1.42]} radius={0.01} smoothness={2} position={[0, 3.16, 0]}>
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.7} />
      </RoundedBox>

      {/* Fluted back panel */}
      {[-1.02, -0.34, 0.34, 1.02].map((x, index) => (
        <mesh key={x} position={[x, 1.72, -0.675]}>
          <boxGeometry args={[0.5, 2.7, 0.018]} />
          <meshStandardMaterial color={index % 2 === 0 ? '#e6dbc9' : '#e9dfd0'} roughness={0.92} />
        </mesh>
      ))}

      {/* Hanging rail */}
      <mesh position={[0, 2.1, -0.27]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.017, 0.017, 2.72, 12]} />
        <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
      </mesh>
      {[-1.4, 1.4].map((x) => (
        <mesh key={x} position={[x, 2.1, -0.27]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.014, 0.014, 0.16, 8]} />
          <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
        </mesh>
      ))}

      {/* Lower shelf */}
      <RoundedBox args={[3.02, 0.05, 0.92]} radius={0.01} smoothness={2} position={[0, 0.68, 0.17]} castShadow>
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.62} metalness={0.03} />
      </RoundedBox>
      <mesh position={[0, 0.655, 0.63]}>
        <boxGeometry args={[3.02, 0.07, 0.02]} />
        <meshStandardMaterial color={BRASS} metalness={0.8} roughness={0.35} />
      </mesh>

      {/* Lower drawer fronts */}
      {[-0.77, 0.77].map((x) => (
        <group key={`drawer-${x}`}>
          <RoundedBox
            args={[1.42, 0.4, 0.05]}
            radius={0.01}
            smoothness={2}
            position={[x, 0.42, 0.6]}
            castShadow
          >
            <meshStandardMaterial color={CREAM_LIGHT} roughness={0.58} metalness={0.03} />
          </RoundedBox>
          <mesh position={[x, 0.42, 0.635]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.011, 0.011, 0.24, 8]} />
            <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
          </mesh>
        </group>
      ))}

      {/* Soft interior lighting bars */}
      {[-1.1, 1.1].map((x) => (
        <mesh key={x} position={[x, 3.12, 0.1]}>
          <boxGeometry args={[0.8, 0.018, 0.05]} />
          <meshStandardMaterial color="#fff3dd" emissive="#ffdfae" emissiveIntensity={2.4} />
        </mesh>
      ))}
    </group>
  );
}

function CameraRig() {
  const { camera, size } = useThree();
  const mode = useRef('');

  useEffect(() => {
    const narrow = size.width / Math.max(size.height, 1) < 0.95;
    const nextMode = narrow ? 'narrow' : 'wide';
    if (mode.current === nextMode) return;
    mode.current = nextMode;
    const perspective = camera as THREE.PerspectiveCamera;
    perspective.position.set(0, narrow ? 2.05 : 1.98, narrow ? 8.4 : 7.0);
    perspective.fov = narrow ? 44 : 40;
    perspective.updateProjectionMatrix();
    perspective.lookAt(0, 1.58, 0);
  }, [camera, size.width, size.height]);

  return null;
}

type SceneProps = {
  products: Product[];
  active: boolean;
  open: boolean;
  onToggleOpen: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  reducedMotion: boolean;
  onReady: () => void;
};

export function WardrobeScene({
  products,
  active,
  open,
  onToggleOpen,
  selectedId,
  onSelect,
  onHover,
  reducedMotion,
  onReady,
}: SceneProps) {
  useEffect(() => {
    const previous = document.body.style.cursor;
    return () => {
      document.body.style.cursor = previous;
    };
  }, []);

  const setCursor = (cursor: string) => {
    document.body.style.cursor = cursor;
  };

  const hanging = useMemo(() => products.slice(0, 4), [products]);
  const folded = useMemo(() => products.slice(4, 8), [products]);

  const hangingPositions = useMemo<[number, number, number][]>(
    () =>
      hanging.map((_, index) => [
        (index - (hanging.length - 1) / 2) * 0.66,
        0,
        -0.27,
      ]),
    [hanging]
  );

  const foldedPositions = useMemo<[number, number, number][]>(
    () =>
      folded.map((_, index) => [
        (index - (folded.length - 1) / 2) * 0.42,
        0.71,
        0.18,
      ]),
    [folded]
  );

  return (
    <Canvas
      dpr={[1, 1.75]}
      frameloop={active ? 'always' : 'never'}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      camera={{ position: [0, 1.98, 7.0], fov: 40, near: 0.1, far: 60 }}
      onCreated={onReady}
    >
      <color attach="background" args={[WALL]} />
      <fog attach="fog" args={[WALL, 9, 18]} />
      <CameraRig />

      <ambientLight intensity={0.85} color="#fff6ea" />
      <directionalLight position={[4.5, 6, 5]} intensity={1.55} color="#fff1dc" />
      <directionalLight position={[-5, 3.5, 2.5]} intensity={0.55} color="#e9eeff" />
      <pointLight position={[0, 2.7, 0.35]} intensity={5.5} distance={4.6} color="#ffdfb0" />
      <pointLight position={[-1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />
      <pointLight position={[1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />

      <Environment resolution={96} frames={1}>
        <Lightformer intensity={2.4} position={[0, 4.5, 3.5]} scale={[7, 4, 1]} color="#fff5e6" />
        <Lightformer intensity={1.3} position={[-4, 2.2, 2]} scale={[2, 4, 1]} color="#ffe9d0" />
        <Lightformer intensity={1.1} position={[4, 2.4, 1.5]} scale={[2, 4, 1]} color="#eef1ff" />
        <Lightformer intensity={0.9} position={[0, 1.4, -4]} scale={[8, 3, 1]} color="#f3e8d8" />
      </Environment>

      <group position={[0, 0, 0]}>
        <WardrobeFrame />
        {hanging.map((product, index) => (
          <HangingGarment
            key={product.id}
            product={product}
            index={index}
            position={hangingPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
          />
        ))}
        {folded.map((product, index) => (
          <FoldedGarment
            key={product.id}
            product={product}
            index={index + 4}
            position={foldedPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
          />
        ))}

        <Door side={-1} open={open} onToggle={onToggleOpen} setCursor={setCursor} />
        <Door side={1} open={open} onToggle={onToggleOpen} setCursor={setCursor} />
      </group>

      {!reducedMotion && (
        <Sparkles
          count={26}
          scale={[2.7, 2.4, 1]}
          position={[0, 1.75, 0.05]}
          size={1.4}
          speed={0.18}
          opacity={0.28}
          color="#fff1d6"
        />
      )}

      {/* Gallery floor and rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[30, 30]} />
        <meshStandardMaterial color={FLOOR} roughness={0.96} metalness={0} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 1.15]}>
        <circleGeometry args={[2.75, 64]} />
        <meshStandardMaterial color="#ddd2c2" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 1.15]}>
        <ringGeometry args={[2.58, 2.62, 64]} />
        <meshStandardMaterial color="#c9b99f" roughness={0.9} />
      </mesh>

      <ContactShadows
        position={[0, 0.012, 0.2]}
        opacity={0.42}
        scale={9}
        blur={2.8}
        far={4}
        frames={1}
        color="#6d5f4d"
      />

      <OrbitControls
        makeDefault
        target={[0, 1.58, 0]}
        enablePan={false}
        enableDamping
        dampingFactor={0.075}
        rotateSpeed={0.7}
        zoomSpeed={0.65}
        minDistance={4.5}
        maxDistance={10.5}
        minPolarAngle={Math.PI * 0.24}
        maxPolarAngle={Math.PI * 0.53}
      />
    </Canvas>
  );
}

export default WardrobeScene;
