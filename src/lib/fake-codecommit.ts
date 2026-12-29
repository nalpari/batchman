/** 테스트에서 쓰는 가짜 CodeCommit. 요청 이름과 내용을 받아 `[상태, 답]`을 준다. */
export function fakeCodeCommit(repo: { name: string; files: Record<string, string>; refs: Record<string, string>; branch?: string }) {
  const error = (type: string): [number, object] => [400, { __type: type, message: "arn:aws:codecommit:r:123456789012:x" }];
  return (action: string, body: Record<string, string>): [number, object] => {
    if (body.repositoryName !== repo.name) return error("RepositoryDoesNotExistException");
    if (action === "GetRepository") return [200, { repositoryMetadata: { repositoryName: repo.name, defaultBranch: repo.branch ?? "main" } }];
    const commitId = repo.refs[body.commitSpecifier];
    if (!commitId) return error("CommitDoesNotExistException");
    if (action === "GetFile") {
      const text = repo.files[body.filePath];
      if (text === undefined) return error("FileDoesNotExistException");
      const content = Buffer.from(text);
      return [200, { commitId, filePath: body.filePath, fileSize: content.length, fileContent: content.toString("base64"), fileMode: "NORMAL", blobId: "b" }];
    }
    if (action !== "GetFolder") return error("UnexpectedAction");
    const folder = body.folderPath.replace(/^\/|\/$/g, "");
    const inside = Object.keys(repo.files).filter((path) => !folder || path.startsWith(`${folder}/`));
    if (!inside.length) return error("FolderDoesNotExistException");
    const names = inside.map((path) => (folder ? path.slice(folder.length + 1) : path));
    const absolutePath = (name: string) => (folder ? `${folder}/${name}` : name);
    const entry = (name: string) => ({ relativePath: name, absolutePath: absolutePath(name) });
    return [
      200,
      {
        commitId,
        folderPath: folder,
        files: names.filter((name) => !name.includes("/")).map(entry),
        subFolders: [...new Set(names.filter((name) => name.includes("/")).map((name) => name.split("/")[0]))].map(entry),
      },
    ];
  };
}
