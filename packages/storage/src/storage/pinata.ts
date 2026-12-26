/**
 * Uploads JSON as a public file to IPFS, with Pinata.
 *
 * @param params.data - The content of the file.
 * @param params.name - The name of the file in the Pinata account.
 * @param params.keyvalues - The metadata of the file in the Pinata account, the values should be strings.
 * @param params.auth - The JWT of Pinata with the permission to write files,
 * PINATA_JWT from the environment by default.
 * @returns The IPFS hash, undefined if the upload failed.
 */
export async function pinJSON(params: {
  data: string | object;
  name?: string;
  keyvalues?: object;
  auth?: string;
}): Promise<string | undefined> {
  const {
    data,
    name = "data.json",
    keyvalues = { library: "zkcloudworker" },
  } = params;
  const auth =
    params.auth ??
    process.env.PINATA_JWT ??
    process.env.NEXT_PUBLIC_PINATA_JWT ??
    process.env.REACT_APP_PINATA_JWT;
  if (!auth)
    throw new Error(
      "pinJSON: auth, PINATA_JWT, NEXT_PUBLIC_PINATA_JWT or REACT_APP_PINATA_JWT should be defined"
    );

  try {
    const form = new FormData();
    form.append("network", "public");
    form.append("name", name);
    form.append("keyvalues", JSON.stringify(keyvalues));
    form.append(
      "file",
      new Blob([JSON.stringify(data)], { type: "application/json" }),
      name
    );

    const res = await fetch("https://uploads.pinata.cloud/v3/files", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + auth,
      },
      body: form,
    });

    if (!res.ok) {
      throw new Error(`Pinata error: status: ${res.status} ${res.statusText}`);
    }

    const responseData = await res.json();
    console.log("saveToIPFS result:", responseData);
    return (responseData as { data?: { cid?: string } } | undefined)?.data?.cid;
  } catch (error: any) {
    console.error("saveToIPFS error:", error?.message);
    return undefined;
  }
}
